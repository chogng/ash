import { testSessionsGitHubService } from './testSessionsGitHubService.js';
import { IAgentsChatPartService } from '../../../workbench/contrib/sessions/browser/agentsView/agentsChatPart.js';
import { IEditorWindowSessionsPresenterService } from '../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessionsPresenter.js';
import { IEditorPartsService } from '../../../workbench/browser/parts/editor/editorParts.js';
import { registerTestEditorWindowChatPart, registerTestEditorWindowNavigation } from '../../../workbench/contrib/sessions/test/browser/testEditorWindowNavigation.js';
import { testSessionPanes } from './testSessionPanes.js';
import { registerClearSlashCommand } from '../../contrib/chat/browser/clearSlashCommand.contribution.js';
import { registerWindow } from '../../../base/browser/window.js';
import { ISessionHostService } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { sessionResource, type ISession } from '../../../workbench/services/sessions/common/session.js';
import { copySession, createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { SEND_IN_BACKGROUND_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IDocsService } from '../../contrib/docs/common/docs.js';
import { ISessionFolderTrustRetryService, SessionFolderTrustRetryService } from '../../../workbench/services/sessions/browser/sessionFolderTrustRetryService.js';
import { ISessionContext } from '../../../workbench/services/sessions/browser/sessionContext.js';
import { IsSessionsWindowContext } from '../../../workbench/common/contextkeys.js';
import { resolveChatContextAttachment, type ResolvedChatContext } from '../../../workbench/services/chat/common/chatContextService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { unavailableOperation } from '../../../platform/agentHost/browser/disconnectedAppServer.js';
import { createDisconnectedLocalGitService } from '../../../platform/git/browser/appServerLocalGitService.js';
import { ISessionFolderAuthorizationService } from '../../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';
import { IBrowserViewWorkbenchService } from '../../../workbench/contrib/browserView/common/browserView.js';
import { codeConversationDefaultsSetting, codeConversationWorkspaceKey, type CodeConversationDefaults } from '../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { AccessibilitySupport, IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { BrowserLayoutService, ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { ILocalGitService } from '../../../platform/git/common/localGitService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionDraftsService, SessionDraftsService } from '../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { IChatEntitlementService } from '../../../workbench/services/chat/common/chatEntitlementService.js';
import { IAgentConnection, IAgentVoiceService, NullAgentVoiceService, IAgentHostInputCompletionService, IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../../platform/agentHost/common/agentService.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { IArtifactCatalogService } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService, createTestDocsService } from '../common/testArtifactCatalogService.js';
import { type IChatWidgetViewOptions, IChatWidgetService } from '../../../workbench/contrib/chat/browser/chat.js';
import { IWorkspacesService } from '../../../platform/workspaces/common/workspaces.js';
import { IProjectService } from '../../../platform/projects/common/projectService.js';
import { IVoiceModeOnboardingService } from '../../../workbench/contrib/agentsVoice/browser/voiceModeOnboarding.js';
import { IAuxiliaryWindowService, type IAuxiliaryWindow } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IChatWindowService } from '../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ChatWindowService } from '../../../workbench/contrib/chatWindow/browser/chatWindowService.js';
import { registerTestChatWindowParts } from '../../../workbench/contrib/chatWindow/test/browser/chatWindowTestServices.js';
import { registerTestWorkbenchHostServices } from '../../../workbench/test/common/workbenchHostTestServices.js';
import { createDisconnectedRendererApi, type IWorkbenchHost } from '../../../workbench/browser/rendererApi.js';
import { IImageEditorService } from '../../../workbench/services/imageEditor/common/imageEditorService.js';
import { ImageEditorService } from '../../../workbench/services/imageEditor/browser/imageEditorService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISessionGroupsService, SessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { TestViewDescriptorService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { ChatEditor } from '../../../workbench/contrib/chat/browser/widgetHosts/editor/chatEditor.js';
import { ChatEditorInput } from '../../../workbench/contrib/chat/browser/widgetHosts/editor/chatEditorInput.js';
import { DraggedEditorIdentifier } from '../../../workbench/browser/parts/editor/editorTabDragAndDrop.js';
import { LocalSelectionTransfer } from '../../../platform/dnd/browser/dnd.js';
import { editorFactoryRegistry } from '../../../workbench/common/editor.js';
import { emptyEditorGroupsService } from '../../../workbench/test/common/testWorkbenchContextKeys.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { ISearchService } from '../../../workbench/services/search/common/search.js';
import { IFileDialogService, DialogResult, IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { ISessionChangesService } from '../../../workbench/services/sessions/common/sessionChangesService.js';
import { IRemoteConnectionService, RemoteConnectionService, UnavailableRemoteConnectionApi } from '../../../platform/remote/common/remoteConnectionService.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';

import { setARIAContainer } from '../../../base/browser/ui/aria/aria.js';
import { ChatResponseResourceFileSystemProvider, IChatResponseResourceFileSystemProvider } from '../../../workbench/contrib/chat/common/widget/chatResponseResourceFileSystemProvider.js';
import { EditorOption } from '../../../editor/common/config/editorOptions.js';
import { installEditorTestGlobals } from '../../../editor/test/browser/editorTestGlobals.js';
import { StorageScope, StorageTarget, IStorageService } from '../../../platform/storage/common/storage.js';
import { createAppServerAgentSessionService, createAppServerAgentThreadService, createAppServerAgentTurnService, createDisconnectedAgentThreadService, createDisconnectedAgentHostInputCompletionService, createAppServerTurnChangesApi } from '../../../platform/agentHost/browser/appServerAgentService.js';
import type { AppServerProtocolClient } from '../../../platform/agentHost/browser/appServerProtocolClient.js';
import { createAppServerAgentModelsService } from '../../../platform/models/browser/appServerAgentModels.js';
import type { ModelListResult, ModelRef, QueueEnqueueParams, ServerNotification, Session as SessionDto, SessionCreateParams, TaskExecution, Thread, ThreadTranscriptSnapshot, TurnInstructions } from '../../../../../.build/protocol/typescript/index.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { toSkillSelectors } from '../../../workbench/contrib/chat/common/skillSelectors.js';
import { KeybindingTestServices } from '../../../workbench/services/keybinding/test/browser/keybindingTestServices.js';
import { AdvisorConfigurationPicker } from '../../../workbench/contrib/advisor/browser/advisor.js';
import { type IOpenSettingsOptions, IPreferencesService, type IPreferencesService as PreferencesService } from '../../../workbench/services/preferences/common/preferences.js';
import { ChatInputPart } from '../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ILanguageModelToolsService } from '../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import { ChatInputEditors } from '../../../workbench/contrib/chat/browser/widget/input/chatInputEditorRegistry.js';
import { chatInputStateChanges, type ChatInputDelegate } from '../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { createTestModel } from '../../../platform/agentHost/test/common/testAppServerProtocol.js';
import { ActionWidgetService, IActionWidgetService } from '../../../platform/actionWidget/browser/actionWidget.js';
import { ILanguageModelsService, LanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import { ChatModelPreferences, LanguageModelsConfigurationService } from '../../../workbench/contrib/chat/browser/languageModelsConfigurationService.js';
import { ILanguageModelsConfigurationService, ModelCatalogConfiguration } from '../../../workbench/contrib/chat/common/languageModelsConfiguration.js';
import { AshChatModel } from '../../contrib/chat/browser/ashChatModel.js';
import { INativeChatModelPreferencesService as INativeChatModelPreferences, NativeChatModelPreferences, NativeChatModelPreferencesService } from '../../contrib/chat/browser/nativeChatModelPreferencesService.js';
import { migrateSettings } from '../../../workbench/services/configuration/browser/configuration.js';
import { initializeTestLocalization } from '../../../workbench/services/localization/test/common/localizationTestUtils.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../nls.js';
import { AccessibleViewRegistry } from '../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { type ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import { IAccountService } from '../../../platform/accounts/common/accountService.js';
import { AppServerAccountService } from '../../../workbench/services/accounts/browser/appServerAccountService.js';
import { IAgentModelsService, type ModelCatalogEntry } from '../../../platform/models/common/agentModels.js';
import { ITurnChangesApi, type ThreadChangesSummary } from '../../../platform/agentHost/common/agentTurnChanges.js';
import { IAppServerHookApi, IAppServerSkillApi, IAppServerApi, IServerEventApi, type AppServerConnectionState } from '../../../platform/agentHost/common/appServerApi.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { ChatAIDisabledSettingId } from '../../../platform/chat/common/chatSettings.js';
import { ChatContextKeys } from '../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../workbench/common/contributions.js';
import { registerTestVoiceInputServices } from '../../../workbench/test/common/testDictationServices.js';
import { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } from '../../../platform/dictation/common/dictation.js';
import { IVoiceCodeTranscriptionClient, VoiceCodeTranscriptionClient } from '../../../workbench/contrib/chat/browser/speechToText/voiceCodeTranscriptionClient.js';
import { IVoiceInputModeService, VoiceInputModeService } from '../../../workbench/contrib/chat/browser/voiceInputMode/voiceInputMode.js';
import { ISpeechService } from '../../../workbench/contrib/speech/common/speechService.js';
import { SpeechService } from '../../../workbench/contrib/speech/browser/speechService.js';
import { createTestEditorServices } from '../../../workbench/test/common/testEditorServices.js';
import { IGitHubService as ISessionsGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IApprovalEnvironmentService, NullApprovalEnvironmentService } from '../../../platform/approvalEnvironment/common/approvalEnvironmentService.js';
import { IFileTextModelService } from '../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { constObservable, observableValue } from '../../../base/common/observable.js';
import { test, teardown, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import type { SessionMutationParams, SessionOperationInput, ThreadTranscriptEntry } from '../../../platform/agentHost/common/agent.js';
import { Separator, type IAction } from '../../../base/common/actions.js';
import type { IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { ISessionsService, SessionsService, type SessionsChatModelPreference, type StoredChatSelection } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { IChatViewFactory, IChatViewSource } from '../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import type { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { CustomViewService } from '../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../workbench/contrib/sessions/browser/customView.js';
import { Disposable, DisposableStore, DisposableTracker, installDisposableTracker, toDisposable } from '../../../base/common/lifecycle.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { IMenuService, MenuId } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { IContextViewService, IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { BrowserContextMenuService } from '../../../platform/contextview/browser/contextMenuService.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { IAgentSessionActionsService, IAgentSessionsService } from '../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { getSingletonServiceDescriptors } from '../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IQuickInputService, QuickInputHideReason, QuickInputType, type IQuickInputHideEvent, type IQuickPick, type IQuickPickItem, type IQuickPickItemButton } from '../../../platform/quickinput/common/quickInput.js';
import { quickInputServiceTestControls, TestQuickInputService } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { ForkConversationActionId } from '../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import type { IPaneComposite } from '../../../workbench/common/panecomposite.js';
import { IViewDescriptorService, ViewContainerLocation, ViewsRegistry, WorkbenchViewRegistry } from '../../../workbench/common/views.js';
import { IPaneCompositePartService } from '../../../workbench/services/panecomposite/browser/panecomposite.js';
import { chatTranscriptListItems, chatListItem, chatTurnErrorListItem, type ChatTurnErrorAction } from '../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { ChatWidgetModel } from '../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation, CHAT_VIEW_CONTAINER_ID, CHAT_VIEW_ID, MOVE_CHAT_TO_EDITOR_COMMAND_ID, MOVE_CHAT_TO_NEW_WINDOW_COMMAND_ID, NEW_CHAT_COMMAND_ID, OPEN_CHAT_BROWSER_COMMAND_ID, OPEN_CHAT_SETTINGS_COMMAND_ID, SHOW_CHAT_HISTORY_COMMAND_ID, TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID } from '../../../workbench/contrib/chat/common/chat.js';
import { ChatConfiguration } from '../../../workbench/contrib/chat/common/constants.js';
import { IChatLayoutService } from '../../../workbench/contrib/chat/common/widget/chatLayoutService.js';
import { ChatLayoutService } from '../../../workbench/contrib/chat/browser/widget/chatLayoutService.js';
import { AgentSessionsViewerOrientation } from '../../../workbench/contrib/chat/browser/agentSessions/agentSessions.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { PreferencesService as BrowserPreferencesService } from '../../../workbench/services/preferences/browser/preferencesService.js';
import { emptyEditorServiceState } from '../../../workbench/test/common/testEditorService.js';
import { IWorkbenchLayoutService, Position, type WorkbenchPartId, type WorkbenchPartVisibilityChangeEvent } from '../../../workbench/services/layout/browser/layoutService.js';
import { ChatService } from '../../../workbench/services/chat/browser/chatService.js';
import { IHostService } from '../../../workbench/services/host/browser/host.js';
import { TestHostService } from '../../../workbench/services/host/test/browser/testHostService.js';
import { ChatHistoryAnchorError, ChatRequestQueueKind, IChatService, type IChatRequestSubmittedEvent, type AdvisorConfig, type ModelProviderCredentialStatus, type ThreadGoal, type ThreadTranscriptUpdateEnvelope, type ThreadUpdateEnvelope, type TurnError } from '../../../workbench/services/chat/common/chatService.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { TestConfigurationService as WorkbenchConfigurationService, TestConfigurationFiles } from '../../../workbench/services/configuration/test/common/testServices.js';
import { TestSessionsManagementService as BaseSessionsManagementService } from '../../services/sessions/test/browser/testSessionsManagementService.js';
import { AppServerSessionsProvider } from '../../../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IDevContainerAgentHostService } from '../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerAgentHostService.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { ViewsService } from '../../../workbench/services/views/browser/viewsService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { Dimension, h } from '../../../base/browser/dom.js';
import { FileKind, IFileService, FileNotFoundError } from '../../../platform/files/common/files.js';
import { ChatAttachmentResolveService, IChatAttachmentResolveService } from '../../../workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { URI } from '../../../base/common/uri.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IOpenerService, type OpenOptions } from '../../../platform/opener/common/opener.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { parseJsonDocument } from '../../../base/common/json.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { ChatTipService, IChatTipService } from '../../../workbench/contrib/chat/browser/chatTipService.js';
import { BrowserLifecycleService } from '../../../workbench/services/lifecycle/browser/lifecycleService.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { ISessionPrimaryProviderServices, ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { SessionProviderServices } from '../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { ISCMService } from '../../../workbench/contrib/scm/common/scm.js';
import { SCMService } from '../../../workbench/contrib/scm/common/scmService.js';
import { QuickChatService } from '../../../workbench/contrib/chat/browser/widgetHosts/chatQuick.js';
import { BtwSlashCommandContribution } from '../../../workbench/contrib/chat/browser/btwSlashCommand.js';
import { SideChatSlashCommandContribution } from '../../../workbench/contrib/chat/browser/sideChatSlashCommand.js';
import { IExtensionService } from '../../../workbench/services/extensions/common/extensionService.js';
import { registerTestExtensionService } from '../../../workbench/test/common/testExtensionServices.js';

const unavailableAuxiliaryWindows = { open: async () => { throw new Error('Unexpected auxiliary window'); } } as unknown as IAuxiliaryWindowService;
const inputResources = new DisposableStore();
const testLifecycle = { onWillShutdown: Event.None } as unknown as ILifecycleService;
// Editor listeners must retire before the next test installs its configuration.
teardown(() => inputResources.clear());
suiteTeardown(() => inputResources.dispose());
function createInputServices(
	contextView: IContextViewService,
	chat: IChatService,
	menus?: IMenuService,
	contextMenus?: IContextMenuService,
	commandScope?: InstantiationService,
	layout?: ILayoutService,
): InstantiationService {
	const editorServices = createCodeEditorServices(inputResources);
	registerTestWorkbenchHostServices(editorServices, createDisconnectedRendererApi());
	if (!editorServices.has(IExtensionService)) registerTestExtensionService(inputResources, editorServices);
	const services = inputResources.add(createTestEditorServices(configurationServices.get(chat), editorServices));
	services.registerInstance(IChatService, chat);
	services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
	services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
	services.registerInstance(ILayoutService, layout ?? inputResources.add(new BrowserLayoutService({ root: contextView.container })));
	services.registerInstance<IBrowserViewWorkbenchService | undefined>(IBrowserViewWorkbenchService, undefined);
	services.registerInstance(ILocalGitService, createDisconnectedLocalGitService(unavailableOperation));
	services.registerInstance(ISessionFolderTrustRetryService, new SessionFolderTrustRetryService());
	services.registerInstance(ISessionFolderAuthorizationService, { _serviceBrand: undefined, isTrusted: async () => true, authorize: async () => true });
	services.registerInstance(IWorkspacesService, { onDidChangeRecentlyOpened: Event.None, getRecentlyOpened: async () => ({ workspaces: [] }) } as unknown as IWorkspacesService);
	services.registerInstance(IProjectService, { onDidChange: Event.None, list: async () => [] } as unknown as IProjectService);
	services.registerInstance(IFileDialogService, {
		showOpenDialog: async () => { throw new Error('Folder browsing is outside this composer fixture'); },
	} as unknown as IFileDialogService);
	services.registerSingleton(IImageEditorService, () => new class extends ImageEditorService { async capture(): Promise<never> { throw new Error('Image capture is outside this fixture'); } }());
	services.registerInstance(ILifecycleService, { onWillShutdown: Event.None } as unknown as ILifecycleService);
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
	services.registerInstance(IEditorGroupsService, emptyEditorGroupsService);
	services.registerInstance(ISearchService, {
		_serviceBrand: undefined,
		registerSearchResultProvider: () => { throw new Error('Search registration is outside this composer fixture'); },
		fileSearch: async () => ({ results: [], messages: [] }),
		textSearch: async () => { throw new Error('Text search is outside this composer fixture'); },
	});
	services.registerInstance(IHostService, new TestHostService());
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerInstance(IContextViewService, contextView);
	services.registerInstance(IMenuService, menus ?? new MenuService(inputResources.add(new CommandService(services)), services.get(IContextKeyService)));
	services.registerInstance(IContextMenuService, contextMenus ?? { showContextMenu: () => { }, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None } as unknown as IContextMenuService);
	services.registerInstance(IDialogService, testDialogService());
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IChatSessionNavigationService, { openConversation: async () => { } } as unknown as IChatSessionNavigationService);
	services.registerInstance(ISessionsService, {
		openSession: async () => { throw new Error('Opening a Code session is outside this composer fixture'); },
	} as unknown as ISessionsService);
	services.registerSingleton(IActionWidgetService, () => services.createInstance(ActionWidgetService));
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IAppServerSkillApi, skillServices.get(chat)!);
	services.registerInstance(IAccessibleViewService, unavailableAccessibleViewService);
	services.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	// The editor parent contains product descriptors, but the host boundary belongs to this scope.
	services.registerSingleton(IVoiceCodeTranscriptionClient, () => services.createInstance(VoiceCodeTranscriptionClient));
	services.registerInstance(IAgentVoiceService, NullAgentVoiceService);
	services.registerInstance(IAgentHostInputCompletionService, createDisconnectedAgentHostInputCompletionService());
	services.registerSingleton(ISpeechService, () => services.createInstance(SpeechService));
	services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
	services.registerSingleton(IVoiceInputModeService, () => services.createInstance(VoiceInputModeService));
	registerTestVoiceInputServices(services);
	// Command actions validate membership against the registry that owns this composer.
	if (commandScope) commandScope.registerInstance(IChatWidgetService, services.get(IChatWidgetService));
	return services;
}
type SessionChatViewPaneTestArguments = ConstructorParameters<typeof SessionChatViewPane> extends [
	...infer Head, IChatWindowService, IContextKeyService, IEditorGroupsService, IOpenerService | undefined, IEditorService | undefined, ISessionProviderScopeService, ISessionsListModelService, IViewsService, IWorkspaceContextService, ISessionHostService, IAgentsChatPartService,
]
	? [...Head, IAuxiliaryWindowService, IContextKeyService, IEditorGroupsService, opener?: IOpenerService, editor?: IEditorService]
	: never;

function registerTestChatHistory(services: InstantiationService): void {
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IAgentSessionsService)![1];
	services.registerSingleton(ISessionDraftsService, () => services.createInstance(SessionDraftsService, undefined, constObservable(false)));
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerSingleton(IAgentSessionsService, () => services.createInstance(descriptor));
}

function registerTestChatWindowService(services: InstantiationService, root: HTMLElement, windows: IAuxiliaryWindowService): void {
	registerTestEditorWindowChatPart(services);
	services.registerInstance(IAuxiliaryWindowService, windows);
	registerTestChatWindowParts(inputResources, services, root, windows);
	services.registerSingleton(IChatWindowService, () => services.createInstance(ChatWindowService, undefined));
}

function createSessionChatViewPane(...args: SessionChatViewPaneTestArguments): InstanceType<typeof SessionChatViewPane> {
	const services = inputResources.add(args[12].createChild());
	if (!services.has(IArtifactCatalogService)) services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
	services.registerInstance(IChatService, args[2]);
	services.registerInstance(ISessionsManagementService, args[3]);
	services.registerInstance(IMenuService, args[4]);
	services.registerInstance(IContextMenuService, args[5]);
	services.registerInstance(IContextViewService, args[6]);
	services.registerInstance(ICommandService, args[7]);
	services.registerInstance(IWorkbenchLayoutService, args[8]);
	services.registerInstance(IFileService, args[9]);
	services.registerInstance(IAccessibleViewService, args[10]);
	services.registerInstance(INotificationService, args[11]);
	services.registerInstance(IConfigurationService, args[13]);
	services.registerInstance(IStorageService, args[14]);
	services.registerInstance(ILifecycleService, args[15]);
	registerTestChatWindowService(services, args[0], args[16]);
	services.registerInstance(IContextKeyService, args[17]);
	services.registerInstance(IEditorGroupsService, args[18]);
	if (args[19]) services.registerInstance(IOpenerService, args[19]);
	if (args[20]) services.registerInstance(IEditorService, args[20]);
	services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionGroupsService, () => services.createInstance(SessionGroupsService));
	registerTestChatHistory(services);
	const mount = registerTestChatViewHost(inputResources, services, args[8]);
	return mount(services.createInstance(SessionChatViewPane, args[0], args[1]));
}

function registerTestChatViewHost(lifetime: DisposableStore, services: InstantiationService, layout: IWorkbenchLayoutService, restoreFocus: () => void = () => { }) {
	let mounted: InstanceType<typeof SessionChatViewPane> | undefined;
	services.registerInstance(IViewsService, {
		focusView: async () => { layout.showPart('chat'); mounted?.focus(); return !!mounted; },
		openViewContainer: async () => { layout.showPart('chat'); return null; },
		closeViewContainer: () => {
			const hadFocus = layout.hasFocus('chat');
			layout.hidePart('chat');
			if (hadFocus) restoreFocus();
		},
	} as unknown as IViewsService);
	return (view: InstanceType<typeof SessionChatViewPane>): InstanceType<typeof SessionChatViewPane> => {
		mounted = view;
		lifetime.add(layout.onDidChangePartVisibility(({ partId, visible }) => {
			if (!view.isDisposed && partId === 'chat') view.setVisible(visible);
		}));
		view.setVisible(layout.isPartVisible('chat'));
		return view;
	};
}

function createChatListWidget(container: HTMLElement, options: ConstructorParameters<typeof ChatListWidget>[1] = {}): InstanceType<typeof ChatListWidget> {
	const services = inputResources.add(createTestEditorServices(undefined, createCodeEditorServices(inputResources)));
	services.registerInstance(ILayoutService, inputResources.add(new BrowserLayoutService({ root: container.ownerDocument.body })));
	services.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
	services.registerInstance(IChatResponseResourceFileSystemProvider, inputResources.add(services.createInstance(ChatResponseResourceFileSystemProvider)));
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { throw new Error('Unexpected media preview'); }, focusActiveEditor() { } });
	return services.createInstance(ChatListWidget, container, options);
}
const browserEnvironment = new JSDOM('<!doctype html><body></body>');
setARIAContainer(browserEnvironment.window.document.body);
const unavailableFileService = {
	onDidChangeFiles: Event.None,
	readFile: async (resource: URI) => { throw new FileNotFoundError(resource); },
	readFileBytes: async () => { throw new Error('File read is unavailable in this test'); },
} as unknown as IFileService;
const unavailableAccessibleViewService = { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService;
const notifications = new TestNotificationService();

const chatByHost = new WeakMap<IWorkbenchHost, IChatService>();
class SessionsManagementService extends BaseSessionsManagementService {
	constructor(api: IWorkbenchHost, artifactCatalog = createTestArtifactCatalogService(), backend?: IChatService) {
		const services = inputResources.add(new InstantiationService());
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		services.registerInstance(IAgentConnection, api);
		services.registerInstance(IArtifactCatalogService, artifactCatalog);
		if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
		services.registerInstance(IAppServerApi, api.appServer);
		services.registerInstance(IAgentSessionService, api.session);
		services.registerSingleton(IDevContainerAgentHostService, () => services.createInstance(DevContainerAgentHostService));
		services.registerInstance(IAgentModelsService, api.model);
		services.registerInstance(IAgentTurnService, api.turn);
		services.registerInstance(IServerEventApi, api.events);
		services.registerSingleton(IChatService, () => backend ?? chatByHost.get(api)!);
		super(services.createInstance(AppServerSessionsProvider, { workspace: () => ({ type: 'current' }), selectWorkspace: async () => undefined }));
	}
}
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	MouseEvent: browserEnvironment.window.MouseEvent,
})) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value,
	});
}
await import(
	'../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.js'
);
await import('../../../workbench/contrib/chat/browser/chat.contribution.js');
const { BrowserContextViewService } = await import(
	'../../../platform/contextview/browser/contextViewService.js'
);
const { SessionChatViewPane } = await import(
	'../../../workbench/contrib/sessions/browser/agentsView/sessionChatViewPane.js'
);
const { ChatViewPane } = await import('../../../workbench/contrib/chat/browser/widgetHosts/viewPane/chatViewPane.js');
const { ChatListWidget } = await import(
	'../../../workbench/contrib/chat/browser/widget/chatListWidget.js'
);
const { BrowserStorageService } = await import('../../../workbench/services/storage/browser/storageService.js');
const testStorageEnvironment = new JSDOM('', { url: 'https://ash.test/' });
const storageResources = new DisposableStore();
const testStorages: InstanceType<typeof BrowserStorageService>[] = [];
const { ChatWidget, openChatMarkdownLink } = await import('../../../workbench/contrib/chat/browser/widget/chatWidget.js');
const { NativeChatWidget } = await import('../../contrib/chat/browser/widget/nativeChatWidget.js');
const { SharedChatInputComposer } = await import('../../../workbench/contrib/sessions/browser/chat/sharedChatInputComposer.js');
const { NewChatWidget } = await import('../../../workbench/contrib/sessions/browser/chat/newChatWidget.js');
await import('../../contrib/chat/browser/sharedChatInputComposer.contribution.js');
const { SharedChatInputComposerContribution } = await import('../../../workbench/contrib/sessions/browser/chat/sharedChatInputComposerToolbar.js');
const { NewChatView } = await import('../../../workbench/contrib/sessions/browser/chat/newChatView.js');
const { ISessionsChatViewStateService, SessionsChatViewStateService } = await import('../../../workbench/contrib/sessions/browser/chat/chatViewStateService.js');
const { ReplyChatInputFactory } = await import('../../../workbench/contrib/sessions/browser/chat/replyChatInput.js');

function createSessionAshChatModel(parent: InstantiationService, chat: IChatService, selection: ConstructorParameters<typeof AshChatModel>[0], sessions: ISessionsManagementService, presentation: ConstructorParameters<typeof AshChatModel>[1] = 'session'): AshChatModel {
	if (selection.kind === 'session' && sessions instanceof SessionsManagementService) sessions.provider.catalog.publishCreated(selection.active.session);
	// The editor fixture's parent can contain the regular window's singleton descriptors.
	const services = inputResources.add(parent.createChild());
	services.registerInstance(IChatService, chat);
	services.registerInstance(ISessionsManagementService, sessions);
	if (!services.has(IArtifactCatalogService)) services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
	if (!services.has(IContextKeyService)) services.registerInstance(IContextKeyService, undefined);
	return services.createInstance(AshChatModel, selection, presentation);
}
const { readNewChatDraftState, writeNewChatDraftState } = await import('../../../workbench/contrib/sessions/common/newChatDraftState.js');
const { createCodeEditorServices } = await import('../../../editor/test/browser/testCodeEditor.js');
await import(
	'../../../workbench/contrib/preferences/browser/preferences.contribution.js'
);
suiteTeardown(() => {
	for (const storage of testStorages) storage.dispose();
	testStorageEnvironment.window.close();
	storageResources.dispose();
	browserEnvironment.window.close();
	for (const name of [
		'window',
		'document',
		'Node',
		'Element',
		'HTMLElement',
		'Event',
		'MouseEvent',
	]) {
		Reflect.deleteProperty(globalThis, name);
	}
});

test('Chat Markdown links route resource, command, and external targets through their owning services', async () => {
	const editorResources: URI[] = [];
	const externalTargets: { target: string; options: OpenOptions; }[] = [];
	const editorService = {
		openEditor: async ({ resource }: { readonly resource: URI; }) => { editorResources.push(resource); },
	} as unknown as IEditorService;
	const openerService = {
		open: async (target: string, options: OpenOptions) => { externalTargets.push({ target, options }); },
	} as unknown as IOpenerService;

	await openChatMarkdownLink('vscode-remote://ssh-remote+host/src/file.ts', openerService, editorService);
	await openChatMarkdownLink('ash-remote://ssh+host/src/ash.ts', openerService, editorService);
	await openChatMarkdownLink('vscode-file://vscode-app/workspace/readme.md', openerService, editorService);
	await openChatMarkdownLink('vscode-remote-resource://ssh-remote+host/workspace/image.png', openerService, editorService);
	await openChatMarkdownLink('vscode-notebook-cell:///workspace/notebook.ipynb#cell-4', openerService, editorService);
	await openChatMarkdownLink('vscode-file://other-host/workspace/secret.md', openerService, editorService);
	await openChatMarkdownLink('vscode-remote-resource://127.0.0.1:9999/vscode-remote-resource?path=%2Fworkspace%2Fsecret.png', openerService, editorService);
	await openChatMarkdownLink('command:ash.open?%5B%22readme.md%22%5D', openerService, editorService);
	await openChatMarkdownLink('mailto:help@example.com', openerService, editorService);
	await openChatMarkdownLink('https://example.com/docs', openerService, editorService);
	await openChatMarkdownLink('private:///workbench/resource', openerService, editorService);
	await openChatMarkdownLink('#section', openerService, editorService);

	assert.deepEqual(editorResources.map(resource => resource.toString()), [
		'ash-remote://ssh+host/src/file.ts',
		'ash-remote://ssh+host/src/ash.ts',
		'file:///workspace/readme.md',
		'ash-remote://ssh+host/workspace/image.png',
		URI.from({ scheme: 'vscode-notebook-cell', path: '/workspace/notebook.ipynb', fragment: 'cell-4' }).toString(),
	]);
	assert.deepEqual(externalTargets.shift(), { target: 'command:ash.open?%5B%22readme.md%22%5D', options: { allowCommands: true, fromUserGesture: true } });
	assert.deepEqual(externalTargets, ['mailto:help@example.com', 'https://example.com/docs'].map(target => ({ target, options: { openExternal: true, fromUserGesture: true, allowContributedOpeners: true } })));
});

test('a Chat host opens web links in its own surface while mail links keep the shared opener', async () => {
	const web: string[] = [];
	const external: string[] = [];
	const opener = { _serviceBrand: undefined, open: async (target: string) => { external.push(target); return true; } } as IOpenerService;
	const openWebLink = async (resource: URI) => { web.push(resource.toString()); };
	for (const target of ['https://example.test/docs#intro', 'http://localhost:3000/', 'mailto:help@example.test']) {
		await openChatMarkdownLink(target, opener, undefined, undefined, undefined, openWebLink);
	}
	assert.deepEqual(web, ['https://example.test/docs#intro', 'http://localhost:3000/']);
	assert.deepEqual(external, ['mailto:help@example.test']);
});

test('Chat loads an Ash remote workspace image through the file service', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	const resource = 'ash-remote://ssh+host/workspace/pixel.png';
	const fake = fakeApi({ sessions: [session('session-1', 'thread-1')], thread: () => thread(`![pixel](${resource})`) });
	const requests: URI[] = [];
	const fileService = {
		onDidChangeFiles: Event.None,
		readFile: async (resource: URI) => { throw new FileNotFoundError(resource); },
		readFileBytes: async (requested: URI) => {
			requests.push(requested);
			return { resource: requested, bytes: new Uint8Array([137, 80, 78, 71]), revision: '1' };
		},
	} as unknown as IFileService;
	const objectUrl = 'blob:https://ash.invalid/remote-image';
	Object.defineProperty(dom.window.URL, 'createObjectURL', { configurable: true, value: () => objectUrl });
	Object.defineProperty(dom.window.URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
	try {
		using contextViewService = new BrowserContextViewService(dom.window.document.body);
		using sessions = new SessionsManagementService(fake.api);
		using contextKeys = new ContextKeyService();
		const services = new InstantiationService();
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		using commands = new CommandService(services);
		const menuService = new MenuService(commands, contextKeys);
		const contextMenuService = { showContextMenu: () => undefined } as unknown as IContextMenuService;
		const paneChat = createChatService(fake.api);
		using pane = createSessionChatViewPane(
			dom.window.document.body,
			{ id: CHAT_VIEW_ID, title: 'Chat' },
			paneChat,
			sessions,
			menuService,
			contextMenuService,
			contextViewService,
			commands,
			testLayoutService(),
			fileService,
			unavailableAccessibleViewService,
			notifications,
			createInputServices(contextViewService, paneChat, menuService, contextMenuService), inputResources.add(new WorkbenchConfigurationService()), inputResources.add(createTestStorage()), testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
		);
		dom.window.document.body.append(pane.element);
		await sessions.initialize();
		await waitFor(() => pane.element.querySelector('img')?.getAttribute('src') === objectUrl);
		assert.deepEqual(requests.map(requested => requested.toString()), [resource]);
		assert.equal(pane.element.querySelector('img')?.getAttribute('alt'), 'pixel');
	} finally {
		dom.window.close();
	}
});

function chatTitleContent(pane: { readonly partTitleProjection: { readonly content?: HTMLElement; } | undefined; }): HTMLElement {
	const content = pane.partTitleProjection?.content;
	assert.ok(content);
	return content;
}

function chatTitleActions(pane: { readonly partTitleProjection: { readonly actions?: HTMLElement; } | undefined; }): HTMLElement {
	const actions = pane.partTitleProjection?.actions;
	assert.ok(actions);
	return actions;
}

test('Chat contribution registers the Chat view in its dedicated Part', () => {
	const registry = ViewsRegistry;

	assert.equal(
		registry.getDefaultViewContainer(ViewContainerLocation.Chat)?.id,
		CHAT_VIEW_CONTAINER_ID,
	);
	assert.deepEqual(
		registry.getViews(CHAT_VIEW_CONTAINER_ID).map((view) => view.id),
		[CHAT_VIEW_ID],
	);
	assert.equal(registry.getDefaultViewContainer(ViewContainerLocation.AuxiliaryBar), undefined);
});

test('registered Chat host rejects missing service registrations before creating a view', () => {
	using services = new InstantiationService();
	const descriptor = ViewsRegistry.getViews(CHAT_VIEW_CONTAINER_ID).find(view => view.id === CHAT_VIEW_ID)!.ctorDescriptor;
	assert.throws(() => services.createInstance(descriptor.ctor, ...descriptor.staticArguments, browserEnvironment.window.document.body, { id: CHAT_VIEW_ID, title: 'Chat' }), /chatService/u);
});

for (const [query, submission] of [
	['A quick question', '/ask A quick question'],
	['/team Explain the parser', '/team Explain the parser'],
] as const) test(`Quick Chat retains its composer through hide, submission of "${query}" and reveal`, async () => {
	const dom = new JSDOM('<!doctype html><body><button>Editor</button></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	using contextView = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({
		sessions: [session('existing', 'existing-thread')],
		createSession: session('session-1', 'thread-1'),
		slashCommands: [{ name: 'team', description: 'Coordinate a task', argumentMode: 'optional' }],
	});
	using sessions = new SessionsManagementService(fake.api);
	using chat = createChatService(fake.api);
	const layout = {
		...testLayoutService(),
		mainContainer: dom.window.document.body,
		activeContainer: dom.window.document.body,
		activeContainerDimension: { width: 1440, height: 900 },
		activeContainerOffset: { top: 0, quickInputTop: 0 },
		onDidLayoutActiveContainer: Event.None,
		onDidChangeActiveContainer: Event.None,
	} as IWorkbenchLayoutService;
	// The Workbench refinement and platform layout share one window-owned registration.
	const services = createInputServices(contextView, chat, undefined, undefined, undefined, layout);
	using pane = createSessionChatViewPane(
		dom.window.document.body, { id: CHAT_VIEW_ID, title: 'Chat' }, chat, sessions,
		services.get(IMenuService), services.get(IContextMenuService), contextView, services.get(ICommandService),
		layout, unavailableFileService, unavailableAccessibleViewService, notifications,
		services, services.get(IConfigurationService), services.get(IStorageService), testLifecycle,
		unavailableAuxiliaryWindows, services.get(IContextKeyService), emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);
	await sessions.initialize();
	await nextTask();
	const mainInput = pane.element.querySelector<HTMLTextAreaElement>('textarea')!;
	typeChatText(dom.window, mainInput, 'Keep the main draft');
	const revision = sessions.navigationRevision;
	using quickInput = new TestQuickInputService({ container: dom.window.document.body, contextKeyService: services.get(IContextKeyService), layoutService: layout, instantiationService: services });
	services.registerInstance(IQuickInputService, quickInput);
	let focusedMain = 0;
	services.registerInstance(IViewsService, {
		getViewWithId: () => pane,
		isViewVisible: () => true,
		focusView: async () => { focusedMain++; pane.focus(); return true; },
	} as unknown as IViewsService);
	using quick = services.createInstance(QuickChatService);
	assert.equal(quick.enabled, true);
	const previousNotifications = notifications.model.getNotifications();
	quick.open();
	await nextTask();
	assert.deepEqual(notifications.model.getNotifications().filter(item => !previousNotifications.includes(item)).map(item => item.message), []);
	await waitFor(() => dom.window.document.querySelector('.ash-quick-chat textarea') !== null);
	const original = dom.window.document.querySelector<HTMLElement>('.ash-quick-chat .ash-chat')!;
	const input = original.querySelector<HTMLTextAreaElement>('textarea')!;
	assert.equal(original.querySelector<HTMLElement>('.ash-chat-welcome')?.hidden, true);
	const contextKeys = services.get(IContextKeyService);
	assert.equal(contextKeys.getContext(input).getValue(ChatContextKeys.inChatSession.key), true);
	assert.equal(contextKeys.getContext(input).getValue(ChatContextKeys.inChatInput.key), true);
	assert.equal(contextKeys.getContext(input).getValue(ChatContextKeys.inQuickChat.key), true);
	assert.equal(sessions.navigationRevision, revision);
	assert.equal(sessions.active?.session.sessionId, 'existing');
	assert.equal(mainInput.value, 'Keep the main draft');
	assert.equal(pane.element.querySelectorAll('[role="tab"]').length, 1);
	assert.equal(original.querySelector('.ash-chat-input-agent-menu'), null);
	const helpImplementation = AccessibleViewRegistry.getImplementations().find(provider => provider.name === 'quickChat' && provider.type === AccessibleViewType.Help)!;
	using help = helpImplementation.getProvider(services)!;
	assert.match(help.provideContent(), /workbench.action.quickchat.toggle/);
	typeChatText(dom.window, input, 'Keep the floating draft');
	quick.close();
	assert.equal(dom.window.document.querySelector('.ash-quick-chat'), null);
	quick.open();
	await waitFor(() => original.isConnected);
	assert.equal(original.querySelector('textarea'), input);
	assert.equal(input.value, 'Keep the floating draft');
	const widget = services.get(IChatWidgetService).getAllWidgets().find(widget => widget.domNode === original)!;
	const borrowed = widget as InstanceType<typeof ChatWidget>;
	borrowed.addContext({ id: 'floating-file', kind: 'file', name: 'floating.txt', resolve: async () => ({ name: 'floating.txt', content: 'floating context' }) });
	quick.open({ query });
	await waitFor(() => fake.turnStartRequests.length === 1);
	await nextTask();
	assert.equal(fake.turnStartRequests.length, 1);
	assert.ok(!('mode' in fake.turnStartRequests[0]!));
	assert.ok(fake.turnStartRequests[0]!.input.some(item => item.type === 'text' && item.text === submission));
	assert.equal(sessions.active?.session.sessionId, 'existing');
	quick.close();
	fake.emit({
		method: 'session/thread/transcript/update',
		params: {
			sessionId: 'session-1', threadId: 'thread-1', durableSequence: 1, revision: 2,
			changes: [{ type: 'upsert', entry: { type: 'item', entryId: 'quick-answer', turnId: 'turn-1', transient: true, item: { type: 'agentMessage', itemId: 'quick-answer', turnId: 'turn-1', text: 'Answer received while hidden' } } }],
		},
	});
	quick.open();
	await waitFor(() => original.textContent?.includes('Answer received while hidden') === true);
	const viewImplementation = AccessibleViewRegistry.getImplementations().find(provider => provider.name === 'quickChat' && provider.type === AccessibleViewType.View)!;
	using accessibleView = viewImplementation.getProvider(services)!;
	assert.match(accessibleView.provideContent(), /Answer received while hidden/);
	typeChatText(dom.window, input, 'A later draft');
	const prepared = new DeferredPromise<void>();
	let preparationSignal: AbortSignal | undefined;
	const preparing = borrowed.acquireContext(async signal => {
		preparationSignal = signal;
		await prepared.p;
		return [{ id: 'pending-file', kind: 'file', name: 'pending.txt', resolve: async () => ({ name: 'pending.txt', content: 'Prepared during handoff' }) }];
	});
	await quick.openInChatView();
	assert.equal(focusedMain, 1);
	assert.equal(original.closest('.ash-chat-pane-host') !== null, true);
	assert.equal(contextKeys.getContext(input).getValue(ChatContextKeys.inQuickChat.key), false);
	assert.equal(original.querySelector('textarea'), input);
	assert.equal(input.value, 'A later draft');
	const preparationSurvived = preparationSignal?.aborted === false;
	await prepared.complete();
	await preparing;
	assert.equal(preparationSurvived, true);
	assert.ok((await borrowed.captureDraft())?.draft.contexts.some(context => context.name === 'pending.txt'));
	assert.equal(sessions.active?.session.sessionId, borrowed.sessionId);
	assert.equal(mainInput.value, 'Keep the main draft');
	assert.equal(fake.turnStartRequests.length, 1);
	await services.get(IConfigurationService).updateValue(ChatAIDisabledSettingId, true);
	quick.open();
	await nextTask();
	assert.equal(quick.enabled, false);
	assert.equal(dom.window.document.querySelector('.ash-quick-chat'), null);
});

test('100 catalog sessions instantiate only opened conversations and reconnect those retained drafts', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using browserOwner = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	using contextView = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({ sessions: Array.from({ length: 100 }, (_, index) => session(`session-${index + 1}`, `thread-${index + 1}`)) });
	const subscribed: string[] = [];
	const subscribe = fake.api.thread.subscribe;
	fake.api.thread.subscribe = params => { subscribed.push(params.sessionId); return subscribe(params); };
	using sessions = new SessionsManagementService(fake.api);
	using chat = createChatService(fake.api);
	const services = createInputServices(contextView, chat);
	const menus = services.get(IMenuService);
	using pane = createSessionChatViewPane(
		dom.window.document.body, { id: CHAT_VIEW_ID, title: 'Chat' }, chat, sessions,
		menus, services.get(IContextMenuService), contextView, services.get(ICommandService),
		testLayoutService(), unavailableFileService, unavailableAccessibleViewService, notifications,
		services, services.get(IConfigurationService), services.get(IStorageService), testLifecycle, unavailableAuxiliaryWindows, services.get(IContextKeyService), emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);
	await sessions.initialize();
	await nextTask();
	assert.equal(pane.element.querySelectorAll('.ash-chat[data-session-id]').length, 1);
	assert.deepEqual([...new Set(subscribed)], ['session-1']);
	const first = pane.element.querySelector<HTMLElement>('.ash-chat[data-session-id="session-1"]')!;
	const input = first.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!;
	typeChatText(dom.window, input, 'retained draft');
	sessions.selectThread('session-2', 'thread-2');
	await nextTask();
	assert.equal(pane.element.querySelectorAll('.ash-chat[data-session-id]').length, 2);
	assert.deepEqual([...new Set(subscribed)], ['session-1', 'session-2']);
	subscribed.length = 0;
	fake.emitReady();
	await nextTask();
	assert.deepEqual([...new Set(subscribed)].sort(), ['session-1', 'session-2']);
	sessions.selectThread('session-1', 'thread-1');
	await nextTask();
	assert.equal(pane.element.querySelector('.ash-chat[data-session-id="session-1"]'), first);
	assert.equal(input.value, 'retained draft');
	assert.equal(first.hidden, false);
});

test('Chat title and history switching retain conversations and drafts', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	Object.defineProperty(dom.window, 'ResizeObserver', { configurable: true, value: globalThis.ResizeObserver });
	using contextViewService = new BrowserContextViewService(dom.window.document.body);
	const subscriptionModel = {
		model: { provider: 'openai', model: 'gpt-6.1-sol' },
		displayName: 'GPT-6.1-Sol',
		contextWindow: 128000,
		supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'medium', description: 'Everyday tasks' }, { effort: 'high', description: 'Complex tasks' }] as const,
		defaultReasoningEffort: 'medium' as const,
		effectiveReasoningEffort: 'high' as const,
	};
	const fake = fakeApi({
		sessions: [
			copySession(session('session-1', 'thread-1'), { model: subscriptionModel.model }),
			copySession(session('session-2', 'thread-2'), { model: subscriptionModel.model }),
		],
		models: [subscriptionModel],
	});
	const api = fake.api;
	using sessions = new SessionsManagementService(api);
	using contextKeys = new ContextKeyService();
	// The production window binds this key from its Chat enablement contribution.
	ChatContextKeys.enabled.bindTo(contextKeys).set(true);
	using viewDescriptors = new TestViewDescriptorService({
		registry: ViewsRegistry,
	}, contextKeys);
	const services = new InstantiationService();
	services.registerInstance(IViewDescriptorService, viewDescriptors);
	services.registerInstance(IPaneCompositePartService, testChatPartService);
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	using configuration = new WorkbenchConfigurationService();
	await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
	services.registerInstance(IConfigurationService, configuration);
	using storage = createTestStorage();
	services.registerInstance(IStorageService, storage);
	let preferencesEditorTarget: import('../../../workbench/services/editor/common/editorService.js').EditorOpenTarget | undefined;
	let preferencesOptions: IOpenSettingsOptions | undefined;
	using chat = createChatService(api);
	let shownContextMenuActions: readonly IAction[] = [];
	const contextMenuService = {
		contextMenuStyle: 'custom',
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		hideContextMenu() { },
		showContextMenu: (options: { readonly getActions: () => readonly IAction[]; }) => {
			shownContextMenuActions = options.getActions();
		},
	} as unknown as IContextMenuService;
	services.registerInstance(IContextMenuService, contextMenuService);
	using quickInput = new TestQuickInputService({
		instantiationService: services,
		container: dom.window.document.body,
		contextKeyService: contextKeys
	});
	using keybindingFiles = new KeybindingTestServices();
	using editorServices = createTestEditorServices(undefined, keybindingFiles.services);
	editorServices.registerInstance(IDialogService, testDialogService());
	using preferences: PreferencesService = new BrowserPreferencesService({
		...emptyEditorServiceState,
		openEditor: async (_input, options, target) => {
			preferencesEditorTarget = target;
			preferencesOptions = options as IOpenSettingsOptions;
		},
		focusActiveEditor() { },
	}, editorServices.get(IFileTextModelService), keybindingFiles.files, keybindingFiles.profiles, editorServices, editorServices.get(IConfigurationService), editorServices.get(IWorkspaceContextService), emptyEditorGroupsService);
	services.registerInstance(IPreferencesService, preferences);
	services.registerInstance(IChatService, chat);
	services.registerInstance(ISessionsManagementService, sessions);
	registerTestChatHistory(services);
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionGroupsService, () => services.createInstance(SessionGroupsService));
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IAppServerSkillApi, skillServices.get(chat)!);
	services.registerInstance(IQuickInputService, quickInput);
	services.registerInstance(IDialogService, testDialogService());
	services.registerInstance(IContextKeyService, contextKeys);
	services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	registerTestEditorWindowNavigation(services);
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contextKeys);
	const layout = testLayoutService();
	let chatView: InstanceType<typeof SessionChatViewPane> | undefined;
	services.registerInstance(IWorkbenchLayoutService, layout);
	services.registerInstance(IViewsService, {
		openView: async () => chatView,
		focusView: async () => true,
		getViewWithId: () => chatView,
	} as unknown as IViewsService);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(INotificationService, notifications);
	using pane = createSessionChatViewPane(
		dom.window.document.body,
		{
			id: CHAT_VIEW_ID,
			title: 'Chat',
		},
		chat,
		sessions,
		menuService,
		contextMenuService,
		contextViewService,
		commands,
		layout,
		unavailableFileService,
		unavailableAccessibleViewService,
		notifications,
		createInputServices(contextViewService, chat, menuService, contextMenuService), configuration, storage, testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
	);
	chatView = pane;
	const title = h(dom.window.document, 'div');
	title.className = 'ash-pane-composite-title';
	title.append(chatTitleContent(pane), chatTitleActions(pane));
	dom.window.document.body.append(title, pane.element);

	await sessions.initialize();
	await nextTask();

	const titleButton = title.querySelector<HTMLButtonElement>('.ash-chat-view-title-button')!;
	const toolbar = title.querySelector(
		'.ash-chat-title-actions > .ash-action-bar',
	);
	const layoutToolbar = title.querySelector<HTMLElement>(
		'.ash-chat-title-layout-actions',
	);
	assert.equal(title.querySelector('[role=tablist]'), null);
	assert.equal(titleButton.textContent, 'Session session-1');
	assert.equal(toolbar?.getAttribute('role'), 'toolbar');
	assert.equal(toolbar?.classList.contains('ash-toolbar'), true);
	assert.equal(
		chatTitleContent(pane).nextElementSibling,
		chatTitleActions(pane),
	);
	assert.deepEqual(
		[...toolbar?.querySelectorAll<HTMLElement>('[data-action-id]') ?? []]
			.map((item) => item.dataset.actionId),
		[
			`submenu.${MenuId.ChatNewMenu.id}`,
			SHOW_CHAT_HISTORY_COMMAND_ID,
			'ash.toolbar.moreActions',
		],
	);
	const newChatButton = toolbar?.querySelector<HTMLButtonElement>('.ash-split-action-primary button');
	assert.ok(newChatButton);
	assert.equal(toolbar?.querySelector('.ash-split-action-dropdown button')?.getAttribute('aria-label'), 'New Chat');
	assert.equal(menuService.getMenuActions(MenuId.ChatNewMenu).flatMap(([, actions]) => actions)[0]?.id, NEW_CHAT_COMMAND_ID);
	assert.deepEqual(
		[...toolbar?.querySelectorAll<HTMLButtonElement>('button') ?? []]
			.map((button) => [button.getAttribute('aria-label'), button.title]),
		[['New Chat', ''], ['New Chat', ''], ['Show Chat History', ''], ['More Actions', 'More Actions']],
	);
	for (const button of toolbar?.querySelectorAll('button') ?? []) assert.ok(button.querySelector('.ash-icon'));
	const historyButton = toolbar?.querySelector<HTMLButtonElement>(`[data-action-id="${SHOW_CHAT_HISTORY_COMMAND_ID}"] button`);
	assert.ok(historyButton);
	assert.equal(historyButton.getAttribute('aria-haspopup'), 'dialog');
	for (const anchor of [historyButton, titleButton]) {
		anchor.focus();
		anchor.click();
		await nextTask();
		const picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		assert.equal(picker.anchor, anchor);
		assert.equal(picker.anchorPosition, 'below');
		assert.equal(picker.anchorAlignment, 'right');
		assert.equal(anchor.getAttribute('aria-expanded'), 'true');
		await quickInput.cancel();
		await nextTask();
		assert.equal(anchor.getAttribute('aria-expanded'), 'false');
		assert.equal(dom.window.document.activeElement, anchor);
	}
	newChatButton.click();
	const titleDraftId = sessions.activeUntitledSession?.untitledSessionId;
	assert.ok(titleDraftId);
	sessions.discardUntitledSession(titleDraftId);
	sessions.selectThread('session-1', 'thread-1');
	assert.ok(toolbar?.querySelector('.ash-button-label'));
	assert.ok(toolbar?.querySelector('.ash-icon'));
	assert.ok(layoutToolbar?.querySelector(
		`[data-action-id="${TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID}"]`,
	));
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')?.hidden, true);
	assert.equal(configuration.getValue(AGENT_SESSIONS_PRESENTATION_SETTING), AgentSessionsPresentation.List);
	assert.equal(pane.minimumWidth, 0);
	await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
	layoutToolbar?.querySelector<HTMLButtonElement>('button')?.focus();
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	const sessionsSidebar = pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar');
	assert.equal(sessionsSidebar?.hidden, false);
	assert.equal(contextKeys.getValue('agentSessionsSidebarVisible'), true);
	const sessionsTree = await waitForSessionsTree(pane);
	assert.equal(sessionsTree.getAttribute('role'), 'tree');
	assert.equal(sessionsSidebar?.contains(dom.window.document.activeElement), true);
	sessionsTree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
	sessionsTree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(sessions.active?.session.sessionId, 'session-2');
	assert.equal(sessionsSidebar?.hidden, true);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-pane-host')?.hidden, false);
	await nextTask();
	assert.equal(pane.element.querySelector('.ash-chat:where(:not([hidden]))')?.contains(dom.window.document.activeElement), true);
	layoutToolbar?.querySelector<HTMLButtonElement>('button')?.focus();
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-pane-host')?.hidden, false);
	assert.equal(pane.element.querySelector('.ash-chat-body')?.classList.contains('sessions-sidebar-visible'), true);
	const search = sessionsSidebar?.querySelector<HTMLInputElement>('.ash-agent-sessions-search');
	assert.ok(search);
	search.value = 'session-1';
	search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	await waitForSessionsTree(pane);
	sessionsTree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
	sessionsTree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	search.value = '';
	search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	sessionsSidebar?.querySelector<HTMLButtonElement>('.ash-chat-sessions-new')?.click();
	const draftId = sessions.activeUntitledSession?.untitledSessionId;
	assert.ok(draftId);
	assert.equal(sessions.activeUntitledSession?.untitledSessionId, draftId);
	const paneHost = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host');
	assert.ok(paneHost);
	const activeTab = chatTitleContent(pane).querySelector<HTMLElement>('.ash-chat-view-title-label');
	const paneChanges = new dom.window.MutationObserver(() => { });
	paneChanges.observe(paneHost, { childList: true });
	sessions.setUntitledSessionAgent(draftId, { name: 'reviewer', description: 'Reviews changes', sourceId: 'directory-1' });
	assert.equal(paneChanges.takeRecords().flatMap(record => [...record.removedNodes]).length, 0);
	assert.equal(chatTitleContent(pane).querySelector<HTMLElement>('.ash-chat-view-title-label'), activeTab);
	paneChanges.disconnect();
	sessions.discardUntitledSession(draftId);
	sessions.selectThread('session-1', 'thread-1');
	assert.equal(sessionsSidebar?.hidden, true);
	layoutToolbar?.querySelector<HTMLButtonElement>('button')?.focus();
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	pane.element.querySelector('.ash-chat-body')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(sessionsSidebar?.hidden, true);
	assert.equal(contextKeys.getValue('agentSessionsSidebarVisible'), false);
	assert.equal(dom.window.document.activeElement, layoutToolbar?.querySelector('button'));
	assert.equal(layoutToolbar?.hidden, false);
	const browserGroup = menuService.getMenuActions(MenuId.ChatTitle).filter(([group]) => group !== 'navigation')[0]!;
	assert.equal(browserGroup[0], '0_browser');
	assert.deepEqual(browserGroup[1].map(action => [action.id, action.label, action.enabled]), [[OPEN_CHAT_BROWSER_COMMAND_ID, 'Open Browser', false]]);
	const nativeContext = contextKeys.createKey<boolean>('isNative', false);
	nativeContext.set(true);
	assert.equal(menuService.getMenuActions(MenuId.ChatTitle).filter(([group]) => group !== 'navigation')[0]![1][0]!.enabled, true);
	nativeContext.set(false);
	const chatActions = menuService.getMenuActions(MenuId.ChatTitle)
		.filter(([group]) => group === 'chatActions')
		.flatMap(([, actions]) => actions);
	assert.deepEqual(
		chatActions.map((action) => ({
			id: action.id,
			label: action.label,
			enabled: action.enabled,
			icon: action.icon,
		})),
		[
			{
				id: MOVE_CHAT_TO_EDITOR_COMMAND_ID,
				label: 'Move Chat to Editor Area',
				enabled: true,
				icon: Lxicon.layoutPanel,
			},
			{
				id: MOVE_CHAT_TO_NEW_WINDOW_COMMAND_ID,
				label: 'Move Chat to New Window',
				enabled: false,
				icon: Lxicon.linkExternal,
			},
			{
				id: OPEN_CHAT_SETTINGS_COMMAND_ID,
				label: 'Chat Settings',
				enabled: true,
				icon: Lxicon.settings,
			},
			{
				id: 'workbench.action.chat.playPetJumpGame',
				label: 'Play Mossball Jump',
				enabled: true,
				icon: undefined,
			},
		],
	);
	assert.deepEqual(menuService.getMenuActions(MenuId.ChatTitle).find(([group]) => group === 'layout')?.[1].map(action => action.label), ['Session display']);
	const layoutChoices = () => menuService.getMenuActions(MenuId.ChatSessionsLayout).flatMap(([, actions]) => actions);
	assert.deepEqual(layoutChoices().map(action => [action.label, action.checked]), [['Tabs', false], ['List', true]]);
	await assert.rejects(configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, 'diagonal'), /Invalid session display mode/);
	const activeInput = paneHost.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
	activeInput.value = 'Keep this draft while switching display modes';
	activeInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationTabs');
	assert.equal(pane.minimumWidth, 0);
	assert.equal(sessionsSidebar?.hidden, true);
	assert.equal(chatTitleContent(pane).querySelectorAll('[role=tab]').length, 2);
	assert.equal(paneHost.querySelector('.ash-chat:not([hidden]) .ash-chat-textarea-input'), activeInput);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	assert.equal(activeInput.value, 'Keep this draft while switching display modes');
	assert.deepEqual(layoutChoices().map(action => action.checked), [false, true]);
	activeInput.value = '';
	activeInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	await chatActions.find(action => action.id === OPEN_CHAT_SETTINGS_COMMAND_ID)!.run();
	assert.equal(dom.window.document.querySelector('.ash-quick-pick-input input'), null);
	assert.equal(preferencesEditorTarget, 'modalGroup');
	assert.equal(preferencesOptions?.section, 'chat-appearance');
	assert.equal(preferencesOptions?.jsonEditor, false);
	assert.ok(!chatTitleContent(pane).querySelector('[role=tab]') || chatTitleContent(pane).querySelector<HTMLElement>('.ash-chat-view-tabs')?.hidden);
	const panel = pane.element.querySelector('.ash-chat:not([hidden])');
	assert.equal(panel?.id, titleButton.getAttribute('aria-controls'));
	assert.equal(panel?.getAttribute('aria-labelledby'), titleButton.querySelector('span')?.id);
	assert.equal(
		pane.element.querySelector(
			'.ash-chat-transcript-scrollable',
		)?.getAttribute('data-scroll-direction'),
		'vertical',
	);
	const chatPanes = pane.element.querySelectorAll<HTMLElement>('.ash-chat-pane-host .ash-chat');
	assert.equal(chatPanes.length, 2);
	for (const chatPane of chatPanes) {
		assert.equal(chatPane.classList.contains('empty'), true);
		assert.equal(chatPane.classList.contains('has-conversation'), false);
		assert.equal(chatPane.querySelector<HTMLElement>(':scope > .ash-chat-goal-banner')?.hidden, true);
		assert.ok(chatPane.querySelector(':scope > .ash-chat-list-widget'));
		assert.ok(chatPane.querySelector(':scope > .ash-chat-input-part'));
		const inputToolbar = chatPane.querySelector<HTMLElement>('.ash-chat-input-toolbars');
		assert.equal(inputToolbar?.getAttribute('role'), 'toolbar');
		assert.deepEqual(
			[...inputToolbar?.querySelectorAll<HTMLElement>('[data-action-id]') ?? []].map((item) => item.dataset.actionId),
			[
				'ash.chat.input.attach',
				'ash.chat.input.model',
				'workbench.action.chat.toggleSpeechToText',
				'ash.chat.input.voice',
			],
		);
		assert.equal(inputToolbar?.querySelector<HTMLElement>('.ash-chat-input-model-action .ash-chat-input-picker-label')?.textContent, subscriptionModel.displayName);
		assert.equal(inputToolbar?.querySelector<HTMLElement>('.ash-chat-input-model-effort')?.textContent, 'High');
		assert.equal(inputToolbar?.querySelector<HTMLElement>('.ash-chat-input-model-action')?.getAttribute('aria-label'), `${subscriptionModel.displayName} High`);
		assert.equal(inputToolbar?.querySelector<HTMLElement>('.ash-chat-input-configuration-action')?.hidden, true);
		assert.equal(inputToolbar?.querySelector('.ash-chat-input-model-access-badge'), null);
		assert.equal(inputToolbar?.querySelector<HTMLButtonElement>("[data-action-id='workbench.action.chat.toggleSpeechToText'] button")?.disabled, true);
		assert.equal(inputToolbar?.querySelector<HTMLButtonElement>("[data-action-id='ash.chat.input.voice'] button")?.disabled, true);
	}
	const firstChatPane = chatPanes[0]!;
	const modelButton = firstChatPane.querySelector<HTMLElement>('.ash-chat-input-model-action');
	modelButton?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	const modelPicker = dom.window.document.querySelector<HTMLElement>('.ash-chat-model-slider-dialog[role="dialog"]')!;
	assert.equal(modelPicker.getAttribute('aria-label'), 'Choose a chat model');
	assert.equal(modelPicker.closest('.ash-context-view')?.parentElement, contextViewService.container);
	assert.equal(modelButton?.getAttribute('aria-expanded'), 'true');
	const summary = modelPicker.querySelector<HTMLButtonElement>('.ash-chat-slider-model-button')!;
	assert.equal(summary.textContent, subscriptionModel.displayName);
	assert.equal(summary.getAttribute('aria-expanded'), 'false');
	assert.equal(dom.window.document.activeElement, summary);
	summary.click();
	assert.equal(modelPicker.querySelector('.ash-chat-slider-effort-card'), null);
	assert.equal(modelPicker.querySelector('[role="slider"]'), null);
	const modelSearch = modelPicker.querySelector<HTMLInputElement>('input[type="search"]')!;
	assert.equal(dom.window.document.activeElement, modelSearch);
	assert.equal(modelSearch.placeholder, 'Search models');
	assert.ok(modelPicker.querySelector('input[role="switch"][aria-label="Auto"]'));
	assert.ok([...modelPicker.querySelectorAll('button')].some(button => button.textContent === 'More Models'));
	const modelRow = () => modelPicker.querySelector<HTMLElement>('[role="menuitemradio"]');
	assert.match(modelRow()?.getAttribute('aria-description') ?? '', /128,000 context tokens/);
	assert.match(modelRow()?.getAttribute('aria-description') ?? '', /Thinking: Low, Medium, High/);
	modelSearch.value = 'no-such-model';
	modelSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	assert.equal(modelRow(), null);
	modelSearch.value = subscriptionModel.displayName;
	modelSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	modelSearch.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
	assert.equal(dom.window.document.activeElement, modelRow());
	modelRow()?.click();
	await waitFor(() => modelPicker.querySelector<HTMLElement>('[role="slider"]') !== null);

	const effort = modelPicker.querySelector<HTMLElement>('[role="slider"]')!;
	assert.equal(effort.getAttribute('aria-valuetext'), 'High');
	assert.equal(effort.getAttribute('aria-description'), 'Complex tasks');
	assert.equal(effort.querySelector('[aria-label="Medium"]')?.getAttribute('aria-description'), 'Everyday tasks');
	effort.focus();
	effort.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
	await waitFor(() => effort.getAttribute('aria-valuetext') === 'Medium');
	assert.equal(effort.title, 'Everyday tasks');
	assert.equal((await api.model.readDefaults()).reasoningEffort, null);
	effort.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(modelPicker.isConnected, false);
	assert.equal(modelButton?.getAttribute('aria-expanded'), 'false');
	assert.equal(modelButton?.querySelector('.ash-chat-input-model-effort')?.textContent, 'Medium');
	assert.equal(firstChatPane.querySelector(".ash-chat-input-agent-menu"), null);
	assert.deepEqual([...chatPanes].map((chatPane) => chatPane.hidden), [false, true]);
	const composerInputs = [...chatPanes].map((chatPane) => {
		const input = chatPane.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input');
		assert.ok(input);
		return input;
	});
	typeChatText(dom.window, composerInputs[0], 'First draft');
	pane.addContext({ id: 'first-context', kind: 'file', name: 'first.txt', resolve: async () => ({ name: 'first.txt', content: 'First context' }) });
	assert.equal(firstChatPane.querySelector<HTMLButtonElement>("[data-action-id='ash.chat.input.send'] button")?.disabled, false);
	assert.equal(firstChatPane.querySelector("[data-action-id='ash.chat.input.voice']"), null);

	await chooseConversation(pane, dom, 1);
	assert.equal(sessions.active?.session.sessionId, 'session-2');
	assert.equal(sessions.active?.threadId, 'thread-2');
	assert.equal(titleButton.textContent, 'Session session-2');
	assert.deepEqual([...chatPanes].map((chatPane) => chatPane.hidden), [true, false]);
	typeChatText(dom.window, composerInputs[1], 'Second draft');
	await chooseConversation(pane, dom, 0);
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	assert.deepEqual([...chatPanes].map((chatPane) => chatPane.hidden), [false, true]);
	assert.equal(composerInputs[0]?.value, 'First draft first.txt ');
	assert.equal(composerInputs[1]?.value, 'Second draft');
	assert.deepEqual((await pane.captureActiveDraft())?.draft.contexts?.map(context => context.name), ['first.txt']);

	assert.equal(title.querySelector<HTMLElement>('.ash-chat-view-tabs')?.hidden, true);
	assert.deepEqual(fake.stopRequests, []);
	const pendingDraft = sessions.createNewSession().composer!;
	await waitFor(() => pane.element.querySelector('.ash-chat:not([hidden])')?.getAttribute('data-untitled-session-id') === pendingDraft.untitledSessionId);
	const draftInput = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) textarea')!;
	typeChatText(dom.window, draftInput, 'Unsent draft');
	pane.addContext({ id: 'unsent-context', kind: 'file', name: 'draft.txt', resolve: async () => ({ name: 'draft.txt', content: 'Draft context' }) });
	await chooseConversation(pane, dom, 1);
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	await chooseConversation(pane, dom, 0);
	assert.equal(sessions.activeUntitledSession?.untitledSessionId, pendingDraft.untitledSessionId);
	assert.equal(draftInput.value, 'Unsent draft draft.txt ');
	assert.deepEqual((await pane.captureActiveDraft())?.draft.contexts?.map(context => context.name), ['draft.txt']);
	assert.equal(composerInputs[0]?.value, 'First draft first.txt ');
	assert.equal(composerInputs[1]?.value, 'Second draft');
	assert.deepEqual(fake.stopRequests, []);

	dom.window.close();
});

test('Chat transcript retains message rows while reordering and revising Markdown', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using list = createChatListWidget(dom.window.document.body);
	list.render([]);
	assert.equal(list.element.querySelector('.ash-chat-item'), null);
	const first = { id: 'first', type: 'agentMessage' as const, text: 'Original **answer**', transient: false };
	const second = { id: 'second', type: 'userMessage' as const, text: 'Question', transient: false };
	list.render([first, second]);
	const firstElement = list.element.querySelector<HTMLElement>('[data-item-id="first"]');
	const secondElement = list.element.querySelector<HTMLElement>('[data-item-id="second"]');
	assert.ok(firstElement && secondElement);

	list.render([second, { ...first, text: 'Revised **answer**' }]);

	assert.deepEqual([...list.element.querySelectorAll<HTMLElement>('.ash-chat-item')].map(element => ({
		id: element.dataset.itemId,
		reused: element === secondElement,
	})), [{ id: 'second', reused: true }, { id: 'first', reused: false }]);
	assert.equal(firstElement.isConnected, true);
	assert.equal(list.element.querySelector('[data-item-id="first"]'), firstElement);
	assert.equal(firstElement.querySelector('p')?.textContent, 'Revised answer');
	assert.ok(!firstElement.textContent?.includes('Original'));
	assert.equal(firstElement.querySelector('strong')?.textContent, 'answer');
	dom.window.close();
});

test('Chat transcript keeps the first visible message in place when history is prepended', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using list = createChatListWidget(dom.window.document.body);
	const viewport = list.element.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
	const transcript = list.element.querySelector<HTMLElement>('.ash-chat-transcript')!;
	Object.defineProperties(viewport, {
		clientHeight: { configurable: true, get: () => 100 },
		scrollHeight: { configurable: true, get: () => transcript.childElementCount * 100 },
	});
	const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
	viewport.getBoundingClientRect = () => rect(0, 100);
	transcript.getBoundingClientRect = () => rect(-viewport.scrollTop, transcript.childElementCount * 100 - viewport.scrollTop);
	const item = (id: string) => ({ id, type: 'userMessage' as const, text: id, transient: false });
	list.render([item('one'), item('two'), item('three')]);
	for (const element of transcript.children) {
		(element as HTMLElement).getBoundingClientRect = () => {
			const top = [...transcript.children].indexOf(element) * 100 - viewport.scrollTop;
			return rect(top, top + 100);
		};
	}
	list.setVisible(true);
	viewport.scrollTop = 100;

	list.render([item('zero'), item('one'), item('two'), item('three')]);

	assert.equal(viewport.scrollTop, 200);
	dom.window.close();
});

test('Turn error cards invoke their typed action without interpreting message text', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	let requestedAction: ChatTurnErrorAction | undefined;
	using list = createChatListWidget(dom.window.document.body, {
		onDidRequestErrorAction: (action) => { requestedAction = action; },
	});
	const item = chatTurnErrorListItem(failedTurn('providerAuth', false, 'same opaque message'));
	assert.ok(item);

	list.render([item]);
	list.element.querySelector<HTMLButtonElement>('.ash-chat-turn-error-action')?.click();

	assert.equal(list.element.querySelector('.ash-chat-item-label')?.textContent, 'Authentication');
	assert.equal(list.element.querySelector('pre')?.textContent, 'same opaque message');
	assert.deepEqual(requestedAction, { type: 'chooseModel', label: 'Choose another model' });
	dom.window.close();
});

/** Exercise the same priority and context selection as the accessible view service. */
function focusedChatHelp(services: ServicesAccessor) {
	const contextKeys = services.get(IContextKeyService);
	for (const implementation of [...AccessibleViewRegistry.getImplementations()]
		.filter(candidate => candidate.type === AccessibleViewType.Help && contextKeys.contextMatchesRules(candidate.when, document.activeElement as HTMLElement))
		.sort((left, right) => right.priority - left.priority)) {
		const provider = implementation.getProvider(services);
		if (provider) { return provider; }
	}
	throw new Error('No accessibility help for the focused composer');
}

async function sessionsInputFixture(send: ChatInputDelegate['send'] = async () => { }, stored?: string, interrupt: ChatInputDelegate['interrupt'] = async () => { }, execution?: IAgentExecutionSettingsService) {
	const resources = new DisposableStore();
	try {
		// jsdom has no canvas measurement; real editor geometry is covered in the browser fixture.
		const canvas = browserEnvironment.window.HTMLCanvasElement.prototype;
		const getContext = canvas.getContext;
		canvas.getContext = () => null;
		resources.add(toDisposable(() => { canvas.getContext = getContext; }));
		const fake = fakeApi({ sessions: [], slashCommands: ['ask', 'plan', 'debug', 'swarm'].map(name => ({ name, description: name, argumentMode: 'optional' })) });
		const sessions = resources.add(new SessionsManagementService(fake.api));
		await sessions.initialize();
		const draft = sessions.createNewSession().composer!;
		const chat = resources.add(createChatService(fake.api));
		const model = resources.add(createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions, execution));
		await model.initialize();
		const contextView = resources.add(new BrowserContextViewService(document.body));
		const parentServices = resources.add(createInputServices(contextView, chat));
		const services = resources.add(parentServices.createChild());
		services.registerInstance(ISessionsManagementService, sessions);
		services.registerInstance(IRemoteConnectionService, resources.add(new RemoteConnectionService(UnavailableRemoteConnectionApi)));
		const storage = resources.add(createTestStorage());
		const notices = resources.add(new TestNotificationService());
		services.registerInstance(IStorageService, storage);
		services.registerInstance(INotificationService, notices);
		services.registerInstance(ILifecycleService, { onWillShutdown: Event.None } as unknown as ILifecycleService);
		services.registerSingleton(IChatTipService, () => services.createInstance(ChatTipService));
		services.registerInstance(IApprovalEnvironmentService, NullApprovalEnvironmentService);
		services.registerInstance(ISessionsGitHubService, testSessionsGitHubService);
		const identity = `untitled:${draft.untitledSessionId}`;
		if (stored !== undefined) storage.store(`sessions.inputDraft:${identity}`, stored, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const delegate: ChatInputDelegate = {
			send, executeCommand: async () => { }, executeServerCommand: async () => { }, interrupt,
			selectModel: async () => { }, selectReasoningEffort: async () => { }, selectAutomaticModel: async () => { },
			listAgents: async () => [], selectAgent: () => { },
			openModelSettings: async () => { }, resolveInteraction: async () => { },
		};
		const composerResources = resources.add(new DisposableStore());
		const composer = composerResources.add(services.createInstance(SharedChatInputComposer, document.body, delegate, model, undefined));
		const input = composerResources.add(composer.input);
		input.render(model.inputState);
		return { input, model, storage, notices, identity, services, delegate, disposeInput: () => composerResources.dispose(), [Symbol.dispose]() { resources.dispose(); } };
	} catch (error) { resources.dispose(); throw error; }
}

async function sessionsWidgetFixture(send: (text: string, signal?: AbortSignal) => Promise<void> = async () => { }, interrupt: () => Promise<void> = async () => { }, history?: readonly ReturnType<typeof chatListItem>[]) {
	const fixture = await sessionsInputFixture();
	try {
		fixture.disposeInput();
		fixture.services.registerSingleton(ISessionsProvidersService, () => new SessionsProvidersService());
		fixture.services.registerSingleton(ISessionsRecentWorkspacesService, () => fixture.services.createInstance(SessionsRecentWorkspacesService));
		fixture.services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
		fixture.services.registerInstance(ISessionChangesService, { _serviceBrand: undefined } as ISessionChangesService);
		fixture.services.registerInstance(ISessionContext, fixture.model);
		fixture.services.registerInstance(ILayoutService, inputResources.add(new BrowserLayoutService({ root: document.body })));
		fixture.model.send = async (text, _skills, _contexts, options) => send(text, options?.signal);
		fixture.model.interrupt = interrupt;
		if (history) Object.defineProperty(fixture.model, 'items', { get: () => history });
		const contribution = fixture.services.createInstance(SharedChatInputComposerContribution);
		const widget = fixture.services.createInstance(NewChatWidget, document.body, { panelId: 'sessions-composer', model: fixture.model, createNewSession: () => { } });
		widget.setVisible(true);
		return { ...fixture, input: widget.input, widget, [Symbol.dispose]() { widget.dispose(); contribution.dispose(); fixture[Symbol.dispose](); } };
	} catch (error) { fixture[Symbol.dispose](); throw error; }
}

test('an embedded reply waits for its own chat and leaves the main composer intact', async () => {
	const sent: string[] = [];
	using fixture = await sessionsWidgetFixture(async text => { sent.push(text); });
	const { model, widget, input } = fixture;
	input.appendToDraft('Keep this draft');
	const ready = model.inputState;
	using changes = new Emitter<void>();
	let loading = true;
	Object.defineProperties(model, {
		inputState: { get: () => loading ? { ...ready, phase: 'loading' } : ready },
		onDidChange: { value: changes.event },
	});
	const stale = widget.sendReply('Do not redirect');
	widget.setVisible(false);
	await assert.rejects(stale, isCancellationError);
	widget.setVisible(true);
	const reply = widget.sendReply('Update the title');
	assert.deepEqual(sent, []);
	loading = false;
	changes.fire();
	await reply;
	assert.deepEqual(sent, ['Update the title']);
	assert.equal((await input.captureDraft())?.draft.text, 'Keep this draft');
});

test('the clear command leaves a new Code composer untitled and sends no message', async () => {
	using fixture = await sessionsWidgetFixture(async () => assert.fail('Unexpected send'));
	using registration = fixture.services.invokeFunction(registerClearSlashCommand);
	const sessions = fixture.services.get(ISessionsManagementService);
	const original = sessions.activeUntitledSession;
	await fixture.widget.acceptInput('/clear');
	assert.equal(sessions.activeUntitledSession, original);
	assert.equal(sessions.untitledSessions.length, 1);
	assert.equal(await fixture.input.captureDraft(), undefined);
});

test('the clear command stays literal in reply-only inputs', async () => {
	const sent: string[] = [];
	using fixture = await sessionsInputFixture(async text => { sent.push(text); });
	fixture.disposeInput();
	using registration = fixture.services.invokeFunction(registerClearSlashCommand);
	using inputOwner = new DisposableStore();
	using input = fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, inputOwner);
	input.render(fixture.model.inputState);
	await input.acceptInput('/clear');
	assert.deepEqual(sent, ['/clear']);
});

test('Sessions Chat and Code virtualize the first full page of prompt and reply pairs', async () => {
	const history = Array.from({ length: 20 }, (_, index) => [
		chatListItem({ type: 'userMessage', itemId: `prompt-${index}`, turnId: `turn-${index}`, text: `Prompt ${index}` }),
		chatListItem({ type: 'agentMessage', itemId: `reply-${index}`, turnId: `turn-${index}`, text: `Reply ${index}` }),
	]).flat();
	using fixture = await sessionsWidgetFixture(undefined, undefined, history);
	const virtualized = () => fixture.widget.element.querySelector('.ash-chat-transcript-virtualized');
	assert.ok(virtualized());
	const mode = AgentWindowModeContext.bindTo(fixture.services.get(IContextKeyService));
	for (const value of ['code', 'chat'] as const) {
		mode.set(value);
		assert.ok(virtualized(), value);
		assert.equal(fixture.widget.element.querySelector('[role="log"]')!.getAttribute('aria-live'), 'off');
	}
	mode.reset();

	const accessibility = fixture.services.get(IAccessibilityService);
	const previous = accessibility.getAccessibilitySupport();
	accessibility.setAccessibilitySupport(AccessibilitySupport.Enabled);
	assert.equal(virtualized(), null);
	assert.equal(fixture.widget.element.querySelectorAll('[role="log"] [data-item-id]').length, history.length);
	assert.equal(fixture.widget.element.querySelector('[role="log"]')!.getAttribute('aria-live'), 'polite');
	accessibility.setAccessibilitySupport(previous);
	assert.ok(virtualized());
});

for (const surface of ['chat', 'cowork'] as const) test(`Sessions ${surface} receives source drops through shared snapshot and undo owners`, async () => {
	using fixture = await sessionsInputFixture();
	fixture.disposeInput();
	let sourceText = 'Original dropped source';
	fixture.services.registerInstance(IFileService, {
		hasProvider: () => true,
		stat: async () => ({ kind: FileKind.File }),
		readFile: async () => ({ content: sourceText }),
	} as unknown as IFileService);
	fixture.services.registerSingleton(IChatAttachmentResolveService, () => fixture.services.createInstance(ChatAttachmentResolveService));
	using composer = surface === 'chat'
		? fixture.services.createInstance(SharedChatInputComposer, document.body, fixture.delegate, fixture.model, undefined)
		: undefined;
	using inputOwner = new DisposableStore();
	using input = composer?.input ?? fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, inputOwner);
	input.render(fixture.model.inputState);
	input.appendToDraft('Review ');
	const values = ['file:///workspace/first.ts', 'file:///workspace/second.ts'];
	const event = new browserEnvironment.window.MouseEvent('drop', { bubbles: true, cancelable: true });
	Object.defineProperty(event, 'dataTransfer', { value: { types: ['ResourceURLs'], files: [], getData: (type: string) => type === 'ResourceURLs' ? JSON.stringify(values) : '' } });
	input.element.querySelector('.ash-chat-input-container')!.dispatchEvent(event);
	assert.equal(event.defaultPrevented, true);
	const captured = (await input.captureDraft())!.draft;
	assert.equal(captured.text, 'Review first.ts second.ts ');
	assert.deepEqual(captured.contexts.map(context => [context.resource, context.content]), values.map(resource => [resource, 'Original dropped source']));
	sourceText = 'Changed after the drop';
	const model = input.inputEditor!.getModel()!;
	model.undo();
	assert.equal(model.getValue(), 'Review ');
	model.redo();
	const restored = (await input.captureDraft())!.draft;
	assert.equal(restored.text, captured.text);
	assert.deepEqual(restored.contexts, captured.contexts);
});

for (const mode of ['chat', 'code'] as const) for (const gesture of ['drop', 'paste'] as const) {
	test(`Sessions ${mode} grants read access only to native files and folders on ${gesture}`, async () => {
		let sent: ResolvedChatContext[] = [];
		using fixture = await sessionsInputFixture(async (_text, _skills, contexts) => {
			sent = await Promise.all((contexts ?? []).map(resolveChatContextAttachment));
		});
		fixture.disposeInput();
		IsSessionsWindowContext.bindTo(fixture.services.get(IContextKeyService)).set(true);
		fixture.services.registerInstance(IFileService, {
			hasProvider: () => true,
			stat: async () => assert.fail('Native files do not require a workspace lookup'),
		} as unknown as IFileService);
		fixture.services.registerSingleton(IChatAttachmentResolveService, () => fixture.services.createInstance(ChatAttachmentResolveService));
		using owner = new DisposableStore();
		using composer = mode === 'code' ? fixture.services.createInstance(SharedChatInputComposer, document.body, fixture.delegate, fixture.model, undefined) : undefined;
		using input = composer?.input ?? fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, owner);
		input.render(fixture.model.inputState);
		input.appendToDraft('Review ');
		const files = ['empty.txt', 'folder.png', 'data.bin'].map(name => {
			const file = new browserEnvironment.window.File([], name);
			Object.defineProperty(file, 'path', { value: '/outside/' + name });
			return file;
		});
		const items = [{ kind: 'string' }, ...files.map(file => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: file.name === 'folder.png' }) }))];
		const formats: Record<string, string> = {
			ResourceURLs: JSON.stringify(['file:///outside/empty.txt', 'file:///outside/folder.png/']),
			'text/uri-list': 'file:///outside/empty.txt\r\nfile:///outside/folder.png/\r\nfile:///workspace/other',
		};
		const transfer = {
			types: ['Files', ...Object.keys(formats)], files, items,
			getData: (type: string) => formats[type] ?? '',
		};
		const event = new browserEnvironment.window.Event(gesture, { bubbles: true, cancelable: true });
		Object.defineProperty(event, gesture === 'paste' ? 'clipboardData' : 'dataTransfer', { value: transfer });
		input.composerForm.dispatchEvent(event);
		assert.equal(event.defaultPrevented, true);
		items.length = 0;
		files.length = 0;
		const draft = (await input.captureDraft())!.draft;
		const model = input.inputEditor!.getModel()!;
		model.undo();
		assert.equal(model.getValue(), 'Review ');
		assert.equal(input.attachmentModel.size, 0);
		model.redo();
		assert.deepEqual((await input.captureDraft())!.draft, draft);
		await input.acceptInput();
		const expected = [
			{ kind: 'file', uri: 'file:///outside/empty.txt' },
			{ kind: 'directory', uri: 'file:///outside/folder.png' },
			{ kind: 'file', uri: 'file:///outside/data.bin' },
		];
		assert.deepEqual(sent.map(item => item.localAttachment), expected);
		assert.deepEqual(sent.map(item => item.content), ['File: file:///outside/empty.txt', 'Directory: file:///outside/folder.png', 'File: file:///outside/data.bin']);
	});
}

for (const mode of ['chat', 'code'] as const) test(`Sessions ${mode} resolves Workbench drops without a local Explorer selection`, async () => {
	using fixture = await sessionsInputFixture();
	fixture.disposeInput();
	IsSessionsWindowContext.bindTo(fixture.services.get(IContextKeyService)).set(true);
	fixture.services.registerInstance(IFileService, {
		hasProvider: () => true,
		stat: async (resource: URI) => ({ kind: resource.path.endsWith('.txt') ? FileKind.File : FileKind.Directory }),
	} as unknown as IFileService);
	fixture.services.registerSingleton(IChatAttachmentResolveService, () => fixture.services.createInstance(ChatAttachmentResolveService));
	using owner = new DisposableStore();
	using composer = mode === 'code' ? fixture.services.createInstance(SharedChatInputComposer, document.body, fixture.delegate, fixture.model, undefined) : undefined;
	using input = composer?.input ?? fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, owner);
	input.render(fixture.model.inputState);
	const drop = (formats: Record<string, string>) => {
		const event = new browserEnvironment.window.Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'dataTransfer', {
			value: {
				types: Object.keys(formats), files: [], items: [], getData: (type: string) => formats[type] ?? '',
			}
		});
		input.composerForm.dispatchEvent(event);
		return event.defaultPrevented;
	};
	assert.equal(drop({ 'text/plain': '/workspace/other' }), false);
	assert.equal(drop({ 'text/uri-list': 'file:///workspace/other' }), false);
	assert.equal(drop({
		CodeEditors: JSON.stringify([{ resource: URI.file('/workspace/selected.txt') }]),
		ResourceURLs: JSON.stringify(['file:///workspace/selected.txt']),
		CodeFiles: JSON.stringify([URI.file('/workspace/selected.txt').fsPath, URI.file('/workspace/folder').fsPath]),
		'text/uri-list': 'file:///workspace/other',
	}), true);
	const contexts = (await input.captureDraft())!.draft.contexts;
	assert.deepEqual(contexts.map(item => [item.resource, item.kind, item.localAttachment]), [
		['file:///workspace/selected.txt', 'file', true],
		['file:///workspace/folder', 'directory', true],
	]);

	assert.equal(drop({ 'application/vnd.code.uri-list': '# folder\r\nfile:///workspace/second\r\n' }), true);
	const folder = (await input.captureDraft())!.draft.contexts.find(item => item.resource === 'file:///workspace/second');
	assert.equal(folder?.kind, 'directory');
	assert.equal(folder.localAttachment, true);

	const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	const resource = URI.file('/workspace/history.txt');
	const version = { resource, readOnly: true, initialText: 'Displayed version' };
	transfer.setData([new DraggedEditorIdentifier({} as DraggedEditorIdentifier['source'], version)], DraggedEditorIdentifier.prototype);
	try {
		assert.equal(drop({ CodeEditors: JSON.stringify([{ resource }]) }), true);
	} finally {
		transfer.clearData(DraggedEditorIdentifier.prototype);
	}
	const history = (await input.captureDraft())!.draft.contexts.find(item => item.resource === resource.toString());
	assert.equal(history?.content, 'Displayed version');
	assert.equal(history.localAttachment, undefined);
});

test('Plugin views bind only to active Agent Window packages with a matching skill source', async () => {
	const { pluginViewOwner } = await import('../../contrib/chat/browser/pluginViews.js');
	const { pluginViewAsset, parsePluginView } = await import('../../contrib/chat/browser/pluginViewModel.js');
	const { ExtensionUiTarget } = await import('../../../platform/extensionManagement/common/extensionManagementService.js');
	const id = { name: 'atlas', source: 'plugin-ash/atlas:skill-source:atlas' };
	const skill = { id, metadata: { 'ash-workbench': '1' }, sourceKind: 'plugin' as const, description: 'Read data', contentDigest: 'sha256:atlas', compatible: true, enabled: true };
	const local = {
		id: 'ash/atlas', version: '1.0.0', digest: 'abc', displayName: 'Atlas', uiTargets: [ExtensionUiTarget.Agents], effective: true,
		granted: true, enabled: true, revoked: false, hasEditorExtensions: false, permissions: [],
	};
	for (const change of [{ granted: false }, { enabled: false }, { revoked: true }, { effective: false }, { uiTargets: [ExtensionUiTarget.IDE] }, { id: 'local/atlas' }]) {
		assert.equal(pluginViewOwner(skill, [{ ...local, ...change }], []), undefined);
	}
	assert.equal(pluginViewOwner({ ...skill, sourceKind: 'directory' }, [local], []), undefined);
	assert.equal(pluginViewOwner({ ...skill, enabled: false }, [local], []), undefined);
	assert.equal(pluginViewOwner({ ...skill, metadata: {} }, [local], []), undefined);
	assert.deepEqual(pluginViewAsset(skill), { version: 1, file: 'workbench.json' });
	assert.deepEqual(pluginViewAsset({ ...skill, metadata: { 'ash-view': '2' } }), { version: 2, file: 'view.json' });
	assert.equal(pluginViewAsset({ ...skill, metadata: { 'ash-view': '3', 'ash-workbench': '1' } }), undefined);
	assert.equal(pluginViewAsset({ ...skill, metadata: { 'ash-workbench': '2' } }), undefined);
	const owner = pluginViewOwner(skill, [local], [])!;
	assert.equal(owner.id, local.id);
	const managed = { ...skill, sourceKind: 'extensions' as const, id: { ...id, source: 'extension_packages-ash.atlas@ash:skill-source:atlas' } };
	const pkg = { id: 'ash.atlas@ash', version: '1.0.0', digest: 'def' };
	const installed = {
		installationId: 'test', state: 'installed' as const, package: pkg,
		summary: { ...pkg, packageType: 'plugin', displayName: 'Atlas', description: '', uiTargets: local.uiTargets },
		capabilities: [{ reference: { id: 'test' }, kind: 'skill' as const, id: 'atlas', contractVersion: '1', permissions: [], authenticationProvider: null }],
	};
	assert.equal(pluginViewOwner(managed, [], [installed])?.id, pkg.id);
	assert.equal(pluginViewOwner(managed, [], [{ ...installed, capabilities: [] }]), undefined);
	assert.equal(pluginViewOwner(managed, [], [{ ...installed, state: 'pendingRemoval' }]), undefined);
	const task = { label: 'Open file', hint: 'Select CSV', prompt: 'Review the data.' };
	const parse = (options: object) => parsePluginView(JSON.stringify({
		version: 1, icon: 'book', headline: { en: 'Test' }, description: 'Test', tasks: [{ ...task, ...options }],
	}), 'view', owner, skill);
	const grid = parse({}).sections.find(block => block.type === 'taskGrid');
	assert.equal(grid?.tasks[0].label, task.label);
	const native = (blocks: object[], tags?: unknown) => parsePluginView(JSON.stringify({ version: 2, icon: 'book', blocks, tags }), 'view', owner, { ...skill, metadata: { 'ash-view': '2' } });
	const button = { type: 'button', label: 'Start', action: 'chat.draft' };
	assert.equal(native([button]).tags, undefined);
	assert.deepEqual(native([button], ['preview']).tags, ['preview']);
	assert.throws(() => native([button], 'preview'));
	assert.throws(() => native([button], [{ label: 'Beta' }]));
	assert.deepEqual(native([button, { type: 'heading', text: 'Test' }]).sections.map(b => b.type), ['button', 'heading']);
	assert.throws(() => native([{ ...button, action: 'chat.send' }]));
	assert.throws(() => native([button, { type: 'html', html: '<script>' }]));
	assert.throws(() => native([button, button]));
	assert.throws(() => native([button, { type: 'plugins', services: [{ id: 'foreign', label: 'Other' }] }]));
	assert.throws(() => native([{ type: 'taskGrid', tasks: [{ ...task, picks: [{ kind: 'folder', label: '$other' }] }] }]));
	assert.throws(() => parse({ drawing: 'M0 0<script>' }));
	assert.throws(() => parse({ prompt: '$other read data' }));
	assert.throws(() => parse({ picks: [{ kind: 'file', label: 'File', extensions: ['*'] }] }));
	assert.throws(() => parse({ query: 'Topic', picks: [{ kind: 'folder', label: 'Output' }] }));
});

test('Plugin view drafts bind the enabled package revision in the compact composer', async () => {
	const id = { name: 'atlas', source: 'plugin-local/atlas:skill-source:atlas' };
	const skill = { id, sourceKind: 'plugin' as const, description: 'Analyze data', contentDigest: 'sha256:atlas', compatible: true, enabled: true };
	const submissions: { text: string; skills: Parameters<ChatInputDelegate['send']>[1]; }[] = [];
	using fixture = await sessionsInputFixture(async (text, skills) => { submissions.push({ text, skills }); });
	fixture.disposeInput();
	using input = fixture.services.createInstance(ReplyChatInputFactory).create(document.body, fixture.delegate, fixture.model, {});
	input.render({ ...fixture.model.inputState, skillSelectors: toSkillSelectors([skill]) });
	const text = '$atlas\n\nFind papers.';
	input.restoreDraft({ text, contexts: [] });
	assert.deepEqual(submissions, []);
	await input.acceptInput();
	assert.deepEqual(submissions, [{ text, skills: [{ id, version: { type: 'pinnedDigest', digest: skill.contentDigest } }] }]);
});

test('Cowork composer submits the exact Skill reference through the shared input', async () => {
	const canvas = browserEnvironment.window.HTMLCanvasElement.prototype;
	const originalGetContext = canvas.getContext;
	canvas.getContext = () => null;
	using restoreCanvas = toDisposable(() => { canvas.getContext = originalGetContext; });
	const submissions: { text: string; skills: Parameters<ChatInputDelegate['send']>[1]; }[] = [];
	using fixture = await sessionsInputFixture(async (text, skills) => { submissions.push({ text, skills }); });
	fixture.disposeInput();
	using inputOwner = new DisposableStore();
	using input = fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, inputOwner);
	const skill = { id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest' as const, digest: 'sha256:commit' } };
	input.render({
		...fixture.model.inputState,
		skillSelectors: [{ name: 'commit', description: 'Draft a commit message', source: 'user', skill }],
	});
	await input.acceptInput('$commit staged changes');
	assert.deepEqual(submissions, [{ text: '$commit staged changes', skills: [skill] }]);
});

for (const locale of ['en', 'zh-CN']) test(`Sessions compact composer sends with Enter and keeps voice and dictation beside Stop task in ${locale}`, async () => {
	initializeTestLocalization(locale);
	try {
		const sent: string[] = [];
		let interrupted = 0;
		using fixture = await sessionsWidgetFixture(async text => { sent.push(text); }, async () => { interrupted++; });
		const form = fixture.input.element.querySelector('.ash-chat-input-container')!;
		const footer = fixture.input.element.querySelector('.ash-sessions-chat-input-footer')!;
		assert.ok(form.querySelector('[data-action-id="ash.chat.input.attach"]'));
		const microphone = form.querySelector<HTMLButtonElement>('[data-action-id="workbench.action.chat.toggleSpeechToText"] button')!;
		assert.ok(microphone);
		assert.equal(microphone.getAttribute('aria-label'), locale === 'en' ? 'Dictate message' : '听写');
		const model = '[data-action-id="ash.chat.input.model"]';
		assert.ok(form.querySelector(`.ash-chat-input-inline-toolbar ${model}`));
		assert.equal(footer.querySelector(model), null);
		assert.equal(footer.querySelector('[data-action-id="ash.chat.input.send"]'), null);
		const sendButton = '[data-action-id="ash.chat.input.send"] button';
		const voiceButton = '[data-action-id="ash.chat.input.voice"] button';
		assert.equal(form.querySelector(sendButton), null);
		assert.ok(form.querySelector(voiceButton));
		fixture.input.appendToDraft('Keep this text');
		assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep this text');
		assert.deepEqual(sent, []);
		assert.equal(form.querySelector<HTMLButtonElement>(sendButton)?.disabled, false);
		assert.ok(form.querySelector(`${sendButton} .ash-icon-arrow-up`));
		assert.ok(form.querySelector(voiceButton));
		const actions = form.querySelector('.ash-chat-input-toolbars.ash-chat-input-inline-toolbar');
		assert.ok(actions);
		assert.ok(actions.contains(form.querySelector(sendButton)));
		assert.ok(actions.contains(form.querySelector('[data-action-id="workbench.action.chat.toggleSpeechToText"] button')));
		const meter = footer.querySelector<HTMLButtonElement>('.ash-chat-context-usage-button')!;
		assert.equal(meter.hidden, true);
		assert.equal(meter.hasAttribute('title'), false);
		fixture.input.focus();
		using help = focusedChatHelp(fixture.services);
		assert.match(help.provideContent(), locale === 'en' ? /Dictation inserts editable text without sending it/u : /不会自动发送/u);
		assert.match(help.provideContent(), locale === 'en' ? /the model and thinking effort are on the right inside the input/u : /模型和思考强度位于输入框内右侧/u);
		assert.match(help.provideContent(), locale === 'en' ? /when a response has usage data/u : /收到回复的用量数据/u);
		const editor = form.querySelector('.stanza-editor-input')!;
		editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
		assert.deepEqual(sent, []);
		editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await waitFor(() => sent.length === 1);
		assert.deepEqual(sent, ['Keep this text']);

		fixture.input.render({ ...fixture.model.inputState, canInterrupt: true });
		assert.equal(meter.hidden, true, 'sending the first message does not provide context usage');
		const stop = form.querySelector<HTMLButtonElement>('[data-action-id="ash.chat.input.interrupt"] button')!;
		assert.equal(stop.getAttribute('aria-label'), locale === 'en' ? 'Stop task' : '停止任务');
		assert.ok(stop.querySelector('.ash-icon-stop'));
		assert.ok(form.querySelector(voiceButton));
		assert.ok(form.querySelector('[data-action-id="workbench.action.chat.toggleSpeechToText"] .ash-icon-mic'));
		assert.equal(form.querySelector(sendButton), null);
		fixture.input.appendToDraft('Keep the next draft');
		assert.equal(form.querySelector('[data-action-id="ash.chat.input.interrupt"]'), null);
		editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
		assert.equal(interrupted, 0);
		editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.equal(interrupted, 1);
		assert.deepEqual(sent, ['Keep this text']);
		assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep the next draft');
		fixture.input.render({ ...fixture.model.inputState, canInterrupt: false });
		assert.equal(form.querySelector('[data-action-id="ash.chat.input.interrupt"]'), null);
		assert.ok(form.querySelector('[data-action-id="workbench.action.chat.toggleSpeechToText"] .ash-icon-mic'));
	} finally { initializeTestLocalization('en'); }
});

test('Sessions shows a single context bar during a response and closes its details when usage clears', async () => {
	const sent: string[] = [];
	using fixture = await sessionsWidgetFixture(async text => { sent.push(text); });
	fixture.input.appendToDraft('Keep the draft while inspecting context');
	const state = fixture.model.inputState;
	fixture.input.render({
		...state, canInterrupt: true, contextUsage: {
			estimatedTokens: 800, autoCompactAt: 800, contextWindow: 1000, latestRequestTokens: 780,
			categories: [{ category: 'conversation', tokens: 800 }],
		}
	});
	const meter = fixture.input.element.querySelector<HTMLButtonElement>('.ash-sessions-chat-input-footer .ash-chat-context-usage-button');
	assert.ok(meter);
	assert.equal(meter.parentElement!.lastElementChild, meter);
	assert.equal(meter.hidden, false);
	assert.equal(meter.disabled, false);
	const bar = meter.querySelector('progress')!;
	assert.equal(bar.value, 1);
	assert.equal(bar.getAttribute('aria-hidden'), 'true');
	assert.equal(meter.textContent, '');
	assert.equal(meter.getAttribute('aria-label'), 'Context budget: 100%, estimated input 800 of 800 tokens');
	assert.equal(fixture.input.element.querySelectorAll('.ash-chat-context-usage-button').length, 1);
	meter.click();
	assert.equal(meter.getAttribute('aria-expanded'), 'true');
	const details = document.querySelector('.ash-chat-context-details')!;
	assert.match(details.textContent!, /Estimated input: 800 \/ 800 tokens/u);
	assert.equal(details.querySelector('.ash-chat-context-details-notes'), null);
	assert.deepEqual(sent, []);
	assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep the draft while inspecting context');
	fixture.input.render(state);
	assert.equal(fixture.input.element.querySelector('.ash-chat-context-usage-button'), meter);
	assert.equal(meter.hidden, true);
	assert.equal(meter.textContent, '');
	assert.equal(meter.getAttribute('aria-expanded'), 'false');
	assert.equal(details.isConnected, false);
	assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep the draft while inspecting context');
});

test('Sessions uses the serving model window when Auto has no limit of its own', async () => {
	using fixture = await sessionsWidgetFixture(async () => { });
	const auto = { model: { provider: 'test', model: 'auto' }, displayName: 'Auto', contextWindow: 0, longContext: null };
	const served = { model: { provider: 'test', model: 'served' }, displayName: 'Served', contextWindow: 1000, longContext: false };
	const state = {
		...fixture.model.inputState, models: [auto, served], selectedModel: auto.model, selectedModelEntry: auto, isAutomaticModel: true,
		contextUsage: { estimatedTokens: 250, latestRequestTokens: 230, categories: [], model: served.model },
	};
	fixture.input.render(state);
	const meter = fixture.input.element.querySelector<HTMLButtonElement>('.ash-chat-context-usage-button')!;
	assert.match(meter.getAttribute('aria-label')!, /25%/);
	assert.equal(meter.querySelector('progress')!.value, 0.25);
	fixture.input.render({ ...state, selectedModelEntry: { ...served, contextWindow: 500 }, selectedModel: served.model, isAutomaticModel: false });
	assert.match(meter.getAttribute('aria-label')!, /50%/);
	assert.equal(meter.querySelector('progress')!.value, 0.5);
});

test('Sessions composer forwards its original submission lifetime to the owning widget', async () => {
	let submittedSignal: AbortSignal | undefined;
	using fixture = await sessionsInputFixture(async (_text, _skills, _contexts, options) => { submittedSignal = options?.signal; });
	await fixture.input.acceptInput('Use this composer');
	assert.ok(submittedSignal);
	assert.equal(submittedSignal.aborted, false);
	fixture.input.invalidatePendingInput();
	assert.equal(submittedSignal.aborted, true);
});

test('Sessions composer does not submit when clearing the old input synchronously retires its owner', async () => {
	let sends = 0;
	using fixture = await sessionsInputFixture(async () => { sends++; });
	fixture.input.appendToDraft('The old conversation');
	using transition = fixture.input.inputEditor!.onDidChangeModelContent(() => fixture.input.invalidatePendingInput());
	await fixture.input.acceptInput();
	assert.equal(sends, 0);
	assert.equal(fixture.input.element.classList.contains('has-conversation'), false);
});

test('a reply to a named recipient keeps its prompt without adding a context meter', async () => {
	using fixture = await sessionsInputFixture();
	fixture.disposeInput();
	using composer = fixture.services.createInstance(SharedChatInputComposer, document.body, fixture.delegate, fixture.model, {
		replyOnly: true, inputLabel: 'Message Atlas',
	});
	using input = composer.input;
	input.render(fixture.model.inputState);
	input.setHasConversation(true);
	assert.equal(input.inputEditor!.getOption(EditorOption.placeholder), 'Message Atlas');
	assert.equal(input.element.querySelector('.ash-chat-context-usage-button'), null);
});

test('a failed first send restores the welcome input and its inline model picker', async () => {
	const result = new DeferredPromise<void>();
	using fixture = await sessionsWidgetFixture(() => result.p);
	const { input } = fixture;
	const model = '.ash-chat-input-model-action';
	input.appendToDraft('Try again');
	assert.ok(input.composerForm.querySelector(model));
	const sending = assert.rejects(input.acceptInput(), /First send failed/u);
	await waitFor(() => !!input.element.querySelector('.ash-chat-input-footer ' + model));
	assert.equal(input.composerForm.querySelector(model), null);
	await result.error(new Error('First send failed'));
	await sending;
	assert.equal(input.element.classList.contains('has-conversation'), false);
	assert.ok(input.composerForm.querySelector(model));
	assert.equal(input.element.querySelectorAll(model).length, 1);
	assert.equal((await input.captureDraft())?.draft.text, 'Try again');
});

test('an old Sessions submission failure cannot hide the new submission or replace its unsent text', async () => {
	const oldResult = new DeferredPromise<void>();
	const newResult = new DeferredPromise<void>();
	let sends = 0;
	using fixture = await sessionsWidgetFixture(async () => (++sends === 1 ? oldResult.p : newResult.p));
	const oldSending = fixture.input.acceptInput('Old request');
	await waitFor(() => sends === 1);
	fixture.input.invalidatePendingInput();
	const newSending = fixture.input.acceptInput('New request');
	await waitFor(() => sends === 2);
	fixture.input.appendToDraft('Keep the new unsent text');
	assert.equal(fixture.input.element.classList.contains('has-conversation'), true);
	const oldFailure = assert.rejects(oldSending, /Old request failed/u);
	await oldResult.error(new Error('Old request failed'));
	await oldFailure;
	assert.equal(fixture.input.element.classList.contains('has-conversation'), true);
	assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep the new unsent text');
	await newResult.complete();
	await newSending;
	assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep the new unsent text');
});

test('Task slash commands preserve attachments and queue intent through the composer', async () => {
	const sends: unknown[] = [];
	using fixture = await sessionsInputFixture(async (text, _skills, contexts, options) => {
		sends.push({ text, contexts: contexts?.map(context => context.name), queue: options?.queue });
	});
	const { input, model } = fixture;
	input.render({
		...model.inputState, canInterrupt: true,
		slashCommands: [{ name: 'plan', description: 'Read-only planning', argumentMode: 'optional' }]
	});
	input.appendToDraft('/plan Inspect task.ts');
	input.addContext({ id: 'task', kind: 'file', name: 'task.ts', resolve: async () => ({ name: 'task.ts', content: 'Source' }) });
	assert.equal(fixture.services.get(IContextKeyService).getContext(input.element).getValue(ChatContextKeys.inputStartsTaskCommand.key), true);
	const text = (await input.captureDraft())?.draft.text;
	await input.acceptInput(undefined, { queue: ChatRequestQueueKind.Queued });
	assert.match(text ?? '', /^\/plan Inspect task\.ts/u);
	assert.deepEqual(sends, [{ text, contexts: ['task.ts'], queue: ChatRequestQueueKind.Queued }]);
});

test('Sessions composer discards a legacy Swarm draft without rewriting it', async () => {
	const raw = JSON.stringify({ mode: 'swarm', text: 'Review task.ts ', contexts: [] });
	using fixture = await sessionsInputFixture(undefined, raw);
	const { input, storage, notices, identity } = fixture;
	assert.equal((await input.captureDraft())?.draft, undefined);
	assert.equal(notices.model.getNotifications().length, 1);

	input.appendToDraft('/swarm Review the current project');
	assert.deepEqual(readNewChatDraftState(storage, identity), { text: '/swarm Review the current project', contexts: [] });
});

test('Sessions composer retains corrupt storage through visibility changes until the user edits', async () => {
	const raw = '{unfinished';
	using fixture = await sessionsInputFixture(undefined, raw);
	const { input, storage, notices, identity } = fixture;
	input.setVisible(true);
	input.setVisible(false);
	input.setVisible(true);
	assert.equal(storage.get(`sessions.inputDraft:${identity}`, StorageScope.WORKSPACE), raw);
	assert.equal(notices.model.getNotifications().length, 1);
	assert.match(notices.model.getNotifications()[0]!.message, /Could not restore the Chat draft/u);
	input.appendToDraft('A new draft');
	assert.deepEqual(readNewChatDraftState(storage, identity), { text: 'A new draft', contexts: [] });
});

test('Chinese Sessions draft recovery and accessibility help use the product language catalog', async () => {
	initializeTestLocalization('zh-CN');
	try {
		using fixture = await sessionsInputFixture(undefined, '{unfinished');
		assert.match(fixture.notices.model.getNotifications()[0]!.message, /^无法恢复聊天草稿：/u);
		fixture.input.focus();
		using help = focusedChatHelp(fixture.services);
		assert.ok(help);
		const content = help.provideContent();
		assert.match(content, /已完成的附件仍保留在草稿中/u);
		assert.match(content, /暂不支持远程项目/u);
		assert.match(content, /首次发送时会创建所选的工作树或启动所选开发容器/u);
		assert.match(content, /停止任务/u);
		const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
		assert.match(chinese.bundles.ash['chat.sessions.help'], /新聊天和已有会话的输入区都保持可见/u);
		assert.match(chinese.bundles.ash['chat.sessions.help'], /关闭标签页会保留会话、草稿和运行中的任务/u);
		assert.match(chinese.bundles.ash['chat.sessions.presentation.description'], /以标签页显示已打开的会话/u);
	} finally { resetNlsResolver(); }
});

test('Stop task cancels first-send container preparation while retaining the untitled composer', async () => {
	const fake = fakeApi({ sessions: [] });
	const entered = new DeferredPromise<void>();
	let cancellation: AbortSignal | undefined;
	fake.api.session.invokeRuntime = (_provider, _request, signal) => {
		cancellation = signal;
		void entered.complete();
		return new Promise(() => { });
	};
	using sessions = new SessionsManagementService(fake.api);
	const draft = sessions.createNewSession('Container', { type: 'local', root: '/source' }).composer!;
	sessions.setUntitledSessionWorkspace(draft.untitledSessionId, draft.workspace, { devContainer: true });
	using chat = createChatService(fake.api);
	using widget = createWidgetModel(chat, { kind: 'untitled', session: sessions.activeUntitledSession! }, sessions);
	await widget.initialize();
	const send = widget.send('Keep this unsent task');
	const rejected = assert.rejects(send, isCancellationError);
	await entered.p;
	assert.equal(widget.inputState.canInterrupt, true);
	await widget.interrupt();
	await rejected;
	assert.equal(cancellation?.aborted, true);
	assert.equal(widget.inputState.canInterrupt, false);
	assert.equal(widget.untitledSessionId, draft.untitledSessionId);
	assert.equal(sessions.untitledSessions[0]?.devContainer, true);
	assert.deepEqual(fake.createSessionRequests, []);
	assert.deepEqual(fake.turnStartRequests, []);
});

test('a removed Sessions attachment cannot report a stale draft persistence error', async () => {
	using fixture = await sessionsInputFixture();
	fixture.input.appendToDraft('Keep this task');
	const source = new DeferredPromise<{ name: string; content: string; }>();
	fixture.input.addContext({ id: 'delayed', kind: 'file', name: 'delayed.txt', resolve: () => source.p });
	const capture = fixture.input.captureDraft();
	const editorModel = fixture.input.inputEditor!.getModel()!;
	const start = editorModel.getPositionAt('Keep this task '.length);
	const end = editorModel.getPositionAt('Keep this task delayed.txt'.length);
	editorModel.applyEdits([{
		range: {
			startLineNumber: start.lineNumber, startColumn: start.column,
			endLineNumber: end.lineNumber, endColumn: end.column,
		}, text: ''
	}]);
	const rejected = assert.rejects(capture, /Source unavailable/u);
	await source.error(new Error('Source unavailable'));
	await rejected;
	assert.deepEqual(fixture.notices.model.getNotifications(), []);
	assert.deepEqual(readNewChatDraftState(fixture.storage, fixture.identity), { text: 'Keep this task  ', contexts: [] });
});

test('a Code draft checkpoint saves edits made while its attachment is resolving', async () => {
	using fixture = await sessionsWidgetFixture();
	const source = new DeferredPromise<{ name: string; content: string; }>();
	fixture.input.appendToDraft('Start here');
	fixture.input.addContext({ id: 'delayed', kind: 'file', name: 'source.txt', resolve: () => source.p });

	const saving = fixture.widget.saveState();
	fixture.input.appendToDraft('Keep this later edit');
	await source.complete({ name: 'source.txt', content: 'Source snapshot' });
	await saving;
	fixture.widget.dispose();

	const draft = readNewChatDraftState(fixture.storage, fixture.identity);
	assert.match(draft?.text ?? '', /Keep this later edit/u);
	assert.equal(draft?.contexts[0]?.content, 'Source snapshot');
});

for (const discarded of [false, true]) {
	test(`an attachment resolving after the Code composer closes ${discarded ? 'respects discard' : 'finishes saving'}`, async () => {
		using fixture = await sessionsWidgetFixture();
		const source = new DeferredPromise<{ name: string; content: string; }>();
		fixture.input.addContext({ id: 'delayed', kind: 'file', name: 'source.txt', resolve: () => source.p });
		fixture.widget.dispose();
		if (discarded) writeNewChatDraftState(fixture.storage, undefined, fixture.identity);
		await source.complete({ name: 'source.txt', content: 'Saved after navigation' });
		await setImmediate();
		const saved = readNewChatDraftState(fixture.storage, fixture.identity);
		if (discarded) assert.equal(saved, undefined);
		else assert.equal(saved?.contexts[0]?.content, 'Saved after navigation');
	});
}

test('Sessions composer waits for file paste before sending and clears only the completed request', async () => {
	using globals = installEditorTestGlobals({ FileReader: browserEnvironment.window.FileReader });
	const sent: string[] = [];
	using fixture = await sessionsInputFixture(async (text, _skills, contexts) => {
		assert.equal(text, 'source.txt ');
		for (const context of contexts ?? []) sent.push((await context.resolve()).content);
	});
	const container = fixture.input.composerForm;
	const textPaste = new browserEnvironment.window.Event('paste', { bubbles: true, cancelable: true });
	Object.defineProperty(textPaste, 'clipboardData', { value: { files: [] } });
	container.dispatchEvent(textPaste);
	assert.equal(textPaste.defaultPrevented, false);
	const paste = new browserEnvironment.window.Event('paste', { bubbles: true, cancelable: true });
	Object.defineProperty(paste, 'clipboardData', { value: { files: [new browserEnvironment.window.File(['selected contents'], 'source.txt', { type: 'text/plain' })] } });
	fixture.input.element.querySelector('.ash-chat-input-container')!.dispatchEvent(paste);
	const sending = fixture.input.acceptInput();
	assert.equal(paste.defaultPrevented, true);
	assert.deepEqual(sent, []);
	await sending;
	assert.deepEqual(sent, ['selected contents']);
	assert.equal(await fixture.input.captureDraft(), undefined);
	assert.equal(readNewChatDraftState(fixture.storage, fixture.identity), undefined);
});

test('Sessions composer cancellation keeps the text and prevents a late file from entering the reopened draft', async () => {
	using globals = installEditorTestGlobals({ FileReader: browserEnvironment.window.FileReader });
	let sends = 0;
	using fixture = await sessionsInputFixture(async () => { sends++; });
	fixture.input.appendToDraft('Keep this task');
	const reading = fixture.input.attachFiles([new browserEnvironment.window.File(['late contents'], 'source.txt')]);
	const sending = assert.rejects(fixture.input.acceptInput(), isCancellationError);
	fixture.input.setVisible(false);
	await Promise.all([reading, sending]);
	fixture.input.setVisible(true);
	assert.equal(sends, 0);
	assert.deepEqual((await fixture.input.captureDraft())?.draft, { text: 'Keep this task', contexts: [] });
	assert.deepEqual(fixture.notices.model.getNotifications(), []);
});

for (const background of [false, true]) test(background
	? 'background send keeps the new session composer focused and opens the accepted target'
	: 'sending from one session preserves a later draft during first-session creation', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		using domLifetime = toDisposable(() => dom.window.close());
		Object.defineProperty(dom.window, 'ResizeObserver', { configurable: true, value: globalThis.ResizeObserver });
		dom.window.HTMLCanvasElement.prototype.getContext = () => null;
		using editorResources = new DisposableStore();
		const composerStorage = editorResources.add(createTestStorage());
		const editorRoot = createCodeEditorServices(editorResources);
		registerTestExtensionService(editorResources, editorRoot);
		const editorServices = editorResources.add(createTestEditorServices(undefined, editorRoot, dom.window.document, composerStorage));
		editorServices.registerSingleton(ISessionsProvidersService, () => new SessionsProvidersService());
		editorServices.registerSingleton(ISessionsRecentWorkspacesService, () => editorServices.createInstance(SessionsRecentWorkspacesService));
		editorServices.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!editorServices.has(IDocsService)) editorServices.registerInstance(IDocsService, createTestDocsService());
		editorServices.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());
		editorServices.registerInstance<IBrowserViewWorkbenchService | undefined>(IBrowserViewWorkbenchService, undefined);
		editorServices.registerInstance(IFileDialogService, { showOpenDialog: async () => { throw new Error('Unexpected folder browser'); } } as unknown as IFileDialogService);
		editorServices.registerInstance(IRemoteConnectionService, editorResources.add(new RemoteConnectionService(UnavailableRemoteConnectionApi)));
		editorServices.registerInstance(ISessionChangesService, { _serviceBrand: undefined } as ISessionChangesService);
		editorServices.registerInstance(ILocalGitService, createDisconnectedLocalGitService(unavailableOperation));
		editorServices.registerInstance(ISessionFolderTrustRetryService, new SessionFolderTrustRetryService());
		editorServices.registerInstance(ISessionFolderAuthorizationService, { _serviceBrand: undefined, isTrusted: async () => true, authorize: async () => true });
		editorServices.registerInstance(ILayoutService, editorResources.add(new BrowserLayoutService({ root: dom.window.document.body })));
		editorServices.registerInstance(IWorkspacesService, { onDidChangeRecentlyOpened: Event.None, getRecentlyOpened: async () => ({ workspaces: [] }) } as unknown as IWorkspacesService);
		editorServices.registerInstance(IProjectService, { onDidChange: Event.None, list: async () => [] } as unknown as IProjectService);
		editorServices.registerInstance(ISearchService, {
			_serviceBrand: undefined,
			registerSearchResultProvider: () => { throw new Error('Search registration is outside this composer fixture'); },
			fileSearch: async () => ({ results: [], messages: [] }),
			textSearch: async () => { throw new Error('Text search is outside this composer fixture'); },
		});
		editorServices.registerSingleton(IImageEditorService, () => new class extends ImageEditorService { async capture(): Promise<never> { throw new Error('Image capture is outside this fixture'); } }());
		editorServices.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { assert.fail('Unexpected editor navigation'); }, focusActiveEditor: () => { } });
		editorServices.registerInstance(IEditorGroupsService, emptyEditorGroupsService);
		editorServices.registerInstance(IAgentHostInputCompletionService, createDisconnectedAgentHostInputCompletionService());
		editorServices.registerInstance(IAgentThreadService, createDisconnectedAgentThreadService(async operation => { throw new Error(operation); }));
		editorServices.registerInstance(ISessionsGitHubService, testSessionsGitHubService);
		editorServices.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
		editorServices.registerSingleton(IVoiceCodeTranscriptionClient, () => editorServices.createInstance(VoiceCodeTranscriptionClient));
		editorServices.registerInstance(IAgentVoiceService, NullAgentVoiceService);
		editorServices.registerSingleton(ISpeechService, () => editorServices.createInstance(SpeechService));
		editorServices.registerSingleton(IChatSpeechToTextService, () => editorServices.createInstance(ChatSpeechToTextService));
		editorServices.registerSingleton(IVoiceInputModeService, () => editorServices.createInstance(VoiceInputModeService));
		using contextViewService = new BrowserContextViewService(dom.window.document.body);
		editorServices.registerInstance(IAccessibleViewService, unavailableAccessibleViewService);
		editorServices.registerInstance(INotificationService, notifications);
		const opened: { sessionId: string; threadId: string; }[] = [];
		editorServices.registerInstance(IChatSessionNavigationService, {
			openConversation: async (sessionId: string, threadId: string) => { opened.push({ sessionId, threadId }); },
		} as unknown as IChatSessionNavigationService);
		registerTestVoiceInputServices(editorServices);
		editorServices.registerInstance(IChatTipService, editorResources.add(editorServices.createInstance(ChatTipService)));
		Object.defineProperty(dom.window.performance, 'getEntriesByType', { value: () => [] });
		editorServices.registerInstance(ILifecycleService, editorResources.add(editorServices.createInstance(BrowserLifecycleService, { ownerWindow: dom.window as unknown as Window, onError: (error: unknown) => { throw error; } })));
		let boundThread = thread();
		let rejectStart = background;
		const fake = fakeApi({
			sessions: [],
			thread: () => boundThread,
			createSession: session('session-1', undefined, 'New Chat'),
			createThread: { session: session('session-1', 'thread-1', 'New Chat'), threadId: 'thread-1' },
			startTurnError: () => rejectStart ? new Error('Controlled background failure') : undefined,
		});
		using sessions = new SessionsManagementService(fake.api);
		await sessions.initialize();
		editorServices.registerInstance(ISessionsManagementService, sessions);
		editorServices.registerInstance(ISessionsChatViewStateService, new SessionsChatViewStateService());
		using customViews = editorServices.createInstance(CustomViewService, undefined);
		editorServices.registerInstance(ICustomViewService, customViews);
		using commands = new CommandService(editorServices);
		editorServices.registerInstance(ICommandService, commands);
		using view = editorServices.createInstance(SessionsService, undefined);
		editorServices.registerInstance(ISessionsService, view);
		await view.initialize();
		view.openNewSession();
		const draft = view.codeHost.selection.get();
		if (draft?.kind !== 'untitled') throw new Error('Expected Code draft');
		editorServices.registerInstance(IContextViewService, contextViewService);
		using chat = createChatService(fake.api);
		editorServices.registerInstance(ILanguageModelsService, modelsFor(chat));
		editorServices.registerSingleton(ISessionGitActionsService, () => editorServices.createInstance(SessionGitActionsService));
		editorServices.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
		editorServices.registerInstance(IContextMenuService, { showContextMenu: () => undefined } as unknown as IContextMenuService);
		editorServices.registerInstance(IDialogService, testDialogService());
		editorServices.registerInstance(IChatService, chat);
		editorServices.registerInstance(IConfigurationService, configurationServices.get(chat)!);
		editorServices.registerSingleton(IPromptsService, () => editorServices.createInstance(PromptsService));
		editorServices.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read'); } });
		editorServices.registerInstance(IAppServerSkillApi, fake.api.skills);
		editorServices.registerSingleton(ISCMService, () => editorServices.createInstance(SCMService));
		editorServices.registerInstance(ISessionProviderScopeService, {
			_serviceBrand: undefined,
			onDidChange: Event.None, onDidChangeScopes: Event.None,
			getScopes: () => [], getScope: () => { throw new Error('Unexpected host routing'); }, getProviderScope: () => { throw new Error('Unexpected host routing'); },
			createScope: () => editorServices.createChild(),
		});
		using composerContribution = editorServices.createInstance(SharedChatInputComposerContribution);
		using codeView = editorServices.createInstance(NewChatView, dom.window.document.body, {
			panelId: 'centered-chat', selection: draft, createNewSession: () => { view.openNewSession(); }, onDidChangeInfo: () => { },
		});
		codeView.setVisible(true);
		const widgetModel = codeView.model;
		const widget = editorServices.get(IChatWidgetService).getAllWidgets().find(widget => widget.domNode.id === 'centered-chat');
		assert.ok(widget instanceof NewChatWidget);
		const input = widget.element.querySelector<HTMLElement>('.ash-chat-input-part');
		assert.equal(input?.classList.contains('has-conversation'), false);
		assert.equal(input?.classList.contains('chat-composer'), true);
		const welcomeTip = input?.querySelector('.ash-chat-input-tip');
		assert.ok(welcomeTip);
		const tipSlot = welcomeTip.parentElement;
		const tipAnchor = input?.querySelector(':scope > .ash-sessions-chat-tip-anchor');
		assert.ok(tipAnchor);
		assert.equal(tipSlot?.parentElement, tipAnchor);
		const references = input?.querySelector<HTMLElement>(':scope > .ash-session-chat-input-prs');
		const backgroundActivities = input?.querySelector<HTMLDetailsElement>(':scope > .ash-sessions-background-activities');
		assert.ok(references);
		assert.ok(backgroundActivities);
		assert.equal(references.hidden, true);
		assert.equal(backgroundActivities.hidden, true);
		// Shared notice and status hosts remain mounted between the leading tip and Session controls.
		assert.equal(input?.firstElementChild, tipAnchor);
		assert.equal(references.nextElementSibling, backgroundActivities);
		const artifacts = input?.querySelector<HTMLElement>(':scope > .ash-session-artifacts');
		assert.ok(artifacts?.hidden);
		assert.equal(backgroundActivities.nextElementSibling, artifacts);
		assert.equal(artifacts.nextElementSibling, input?.querySelector('.ash-chat-input-container'));
		assert.equal(input?.lastElementChild, input?.querySelector('.ash-sessions-chat-input-footer'));
		assert.deepEqual([input?.getAttribute('aria-busy'), input?.querySelector('.ash-chat-status, .ash-chat-status-summary')?.textContent], ['true', '']);
		const viewport = widget.element.querySelector('.ash-chat-transcript-viewport');
		assert.equal(viewport?.getAttribute('aria-busy'), 'true');
		await widgetModel.initialize();
		assert.equal(input?.getAttribute('aria-busy'), 'false');
		assert.equal(viewport?.getAttribute('aria-busy'), 'false');
		assert.equal(input?.querySelector('.ash-chat-input-tip'), welcomeTip);
		if (background) {
			codeView.restoreDraft({ text: 'Send this in background', contexts: [] });
			widget.focusInput();
			const focused = dom.window.document.activeElement;
			assert.ok(focused && input?.contains(focused));
			assert.equal(editorServices.get(IChatWidgetService).lastFocusedWidget, widget);
			const before = notifications.model.getNotifications();
			await assert.rejects(commands.executeCommand(SEND_IN_BACKGROUND_COMMAND_ID), /Controlled background failure/);
			assert.equal((await codeView.captureDraft())?.draft.text, 'Send this in background');
			assert.deepEqual(notifications.model.getNotifications(), before);
			assert.equal(sessions.sessions.length, 0);
			rejectStart = false;

			const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
			using locale = toDisposable(resetNlsResolver);
			setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
			await commands.executeCommand(SEND_IN_BACKGROUND_COMMAND_ID);
			assert.equal(fake.createSessionRequests.length, 1);
			assert.equal(fake.turnStartRequests.length, 2);
			assert.equal(dom.window.document.activeElement, focused);
			assert.equal(widgetModel.untitledSessionId, draft.session.untitledSessionId);
			assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
			assert.equal((await codeView.captureDraft())?.draft.text ?? '', '');
			assert.deepEqual(sessions.sessions.map(session => session.sessionId), ['session-1']);
			const sent = notifications.model.getNotifications().at(-1);
			assert.equal(sent?.message, '消息已在后台发送。');
			const open = sent?.actions?.primary?.[0];
			assert.equal(open?.label, '打开会话');
			assert.deepEqual(opened, []);
			await open?.run();
			assert.deepEqual(opened, [{ sessionId: 'session-1', threadId: 'thread-1' }]);

			// Reusing the same input starts another creation with a fresh backend identity.
			const next = await sessions.materializeUntitledSession(draft.session.untitledSessionId);
			assert.equal(next.threadId, 'thread-1');
			assert.equal(fake.createSessionRequests.length, 2);
			assert.notEqual(fake.createSessionRequests[0].commandId, fake.createSessionRequests[1].commandId);
			return;
		}
		const attachment = new DeferredPromise<{ name: string; content: string; }>();
		codeView.addContext({ id: 'code-file', kind: 'file', name: 'code.ts', resolve: () => attachment.p });
		const sending = widget.acceptInput('Start this work');
		view.openNewSession();
		const chatSelection = view.codeHost.selection.get();
		if (chatSelection?.kind !== 'untitled') throw new Error('Expected Chat draft');
		using chatWidget = editorServices.createInstance(NewChatView, dom.window.document.body, {
			panelId: 'separate-chat', selection: chatSelection, createNewSession: () => { view.openNewSession(); }, onDidChangeInfo: () => { },
		});
		chatWidget.setVisible(true);
		const chatDraft = { text: 'Keep my Chat draft', contexts: [{ id: 'chat-file', kind: 'file', name: 'chat.txt', content: 'Chat context', resource: 'file:///workspace/chat.txt' }] };
		chatWidget.restoreDraft(chatDraft);
		const restoredChatDraft = { ...chatDraft, text: 'Keep my Chat draft chat.txt ', contexts: chatDraft.contexts.map(context => ({ ...context, reference: { start: 19, end: 27 } })) };
		await attachment.complete({ name: 'code.ts', content: 'Code context' });
		await sending;
		assert.equal(input?.classList.contains('has-conversation'), true);
		assert.equal(tipSlot?.childElementCount, 0);
		assert.equal(widget.element.querySelector('.ash-chat-input-part'), input);
		assert.equal(widget.sessionId, 'session-1');
		assert.equal(codeView.model, widgetModel);
		assert.deepEqual((await chatWidget.captureDraft())?.draft, restoredChatDraft);
		assert.deepEqual(readNewChatDraftState(composerStorage, `untitled:${chatSelection.session.untitledSessionId}`), restoredChatDraft);
		assert.equal(readNewChatDraftState(composerStorage, 'thread-1'), undefined);
		codeView.dispose();
		assert.equal(widget.isDisposed, true);
		assert.equal(widgetModel.isDisposed, true);
		assert.equal(widget.input.isDisposed, true);
		assert.equal(editorServices.get(IChatWidgetService).getAllWidgets().includes(widget), false);
		assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
		assert.equal(chatWidget.sessionId, undefined);
		view.openSession('session-1', 'thread-1');
		assert.equal(view.codeHost.selection.get()?.kind, 'session');
		assert.equal(await widget.captureDraft(), undefined);
		assert.equal(readNewChatDraftState(composerStorage, 'thread-1'), undefined);

		const selection = view.codeHost.selection.get();
		assert.ok(selection?.kind === 'session');
		const completed = thread('Finished the work');
		const turn = completed.turns[0]!;
		boundThread = {
			...completed, turns: [{
				...turn, items: [
					{ type: 'reasoning', itemId: 'reasoning-1', turnId: turn.turnId, text: 'Checking the workspace', state: [] },
					...turn.items,
				]
			}]
		};
		const openCodeView = (panelId: string) => editorServices.createInstance(NewChatView, dom.window.document.body, {
			panelId, selection, createNewSession: () => { }, onDidChangeInfo: () => { },
		});
		using first = openCodeView('first-transcript');
		first.setVisible(true);
		await first.model.initialize();
		const reasoning = first.element.querySelector<HTMLDetailsElement>('.ash-chat-thinking');
		assert.ok(reasoning);
		assert.equal(reasoning.open, false);
		reasoning.open = true;

		const originalThread = boundThread;
		boundThread = { ...thread('Another conversation'), threadId: 'thread-2' };
		await first.model.selectThread({ ...selection.active, threadId: 'thread-2' });
		assert.equal(first.element.querySelector('.ash-chat-thinking'), null);
		boundThread = originalThread;
		await first.model.selectThread(selection.active);
		assert.equal(first.element.querySelector<HTMLDetailsElement>('.ash-chat-thinking')?.open, true);
		first.dispose();

		using reopened = openCodeView('reopened-transcript');
		await reopened.model.initialize();
		reopened.setVisible(true);
		assert.equal(reopened.element.querySelector<HTMLDetailsElement>('.ash-chat-thinking')?.open, true);
		assert.equal(await reopened.captureDraft(), undefined);
	});

test('an empty Session list opens an untitled session and persists it on its first send', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	using contextViewService = new BrowserContextViewService(dom.window.document.body);
	let failAgentList = false;
	const createdSession = session('session-1', undefined, 'New Chat');
	const attachedSession = session('session-1', 'thread-1', 'New Chat');
	const fake = fakeApi({
		sessions: [],
		agents: [{ name: 'reviewer', description: 'Reviews changes', sourceId: 'directory-1' }],
		agentListFails: () => failAgentList,
		createSession: createdSession,
		createThread: {
			session: attachedSession,
			threadId: 'thread-1',
		},
	});
	const api = fake.api;
	const services = new InstantiationService();
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	using sessions = new SessionsManagementService(api);
	using contextKeys = new ContextKeyService();
	using viewDescriptors = new TestViewDescriptorService({
		registry: new WorkbenchViewRegistry(),
	}, contextKeys);
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(IViewsService, {
		openView: async () => undefined,
		focusView: async () => true,
		getViewWithId: () => undefined,
	} as unknown as IViewsService);
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contextKeys);
	const layout = testLayoutService();
	const contextMenuService = {
		showContextMenu: () => undefined,
	} as unknown as IContextMenuService;
	const paneChat = createChatService(api);
	using pane = createSessionChatViewPane(
		dom.window.document.body,
		{
			id: CHAT_VIEW_ID,
			title: 'Chat',
		},
		paneChat,
		sessions,
		menuService,
		contextMenuService,
		contextViewService,
		commands,
		layout,
		unavailableFileService,
		unavailableAccessibleViewService,
		notifications,
		createInputServices(contextViewService, paneChat, menuService, contextMenuService, services),
		inputResources.add(new WorkbenchConfigurationService()),
		inputResources.add(createTestStorage()),
		testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);

	await sessions.initialize();
	await nextTask();

	const titleLabel = chatTitleContent(pane).querySelector<HTMLElement>('.ash-chat-view-title-label')!;
	assert.equal(titleLabel.textContent, 'New Chat');
	assert.equal(chatTitleContent(pane).querySelectorAll('[role=tab]').length, 1);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-view-empty')?.hidden, true);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.createThreadRequests.length, 0);
	assert.equal(sessions.sessions.length, 0);
	assert.equal(sessions.untitledSessions.length, 1);
	const untitledPane = pane.element.querySelector<HTMLElement>("[role='tabpanel'] .ash-chat");
	assert.ok(untitledPane?.dataset.untitledSessionId);
	const input = untitledPane.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input');
	assert.ok(input);
	assert.equal(untitledPane.classList.contains('empty'), true);
	const welcome = untitledPane.querySelector<HTMLElement>('.ash-chat-welcome')!;
	assert.equal(welcome.hidden, false);
	assert.equal(welcome.querySelector('h2')?.textContent, 'Build with Agent');
	let contextResolutions = 0;
	pane.toggleSessionsSidebar();
	assert.equal(pane.element.querySelector('.ash-chat-body')?.classList.contains('sessions-stacked'), false);
	pane.addContext({
		id: 'commit-1',
		kind: 'scmHistoryItem',
		name: 'abc1234 · Explain context transport',
		resolve: async () => {
			contextResolutions += 1;
			return { name: 'Git commit abc1234', content: 'diff --git a/file b/file' };
		},
	});
	assert.equal(input.value, 'abc1234 · Explain context transport ');
	assert.equal(untitledPane.querySelector('.ash-chat-input-attachments'), null);
	typeChatText(dom.window, input, 'abc1234 · Explain context transport Hello from an untitled session');
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'Enter',
	}));
	assert.equal(untitledPane.classList.contains('empty'), false);
	assert.equal(untitledPane.classList.contains('has-conversation'), true);
	assert.equal(welcome.hidden, true);
	assert.ok(untitledPane.querySelector(':scope > .ash-chat-list-widget'));
	assert.ok(untitledPane.querySelector(':scope > .ash-chat-input-part'));
	await waitFor(() => fake.turnStartRequests.length === 1);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')?.hidden, false);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-pane-host')?.hidden, false);

	assert.equal(fake.createSessionRequests.length, 1);
	assert.deepEqual(fake.createSessionRequests[0]?.agent, { type: 'default' });
	assert.equal(fake.createThreadRequests.length, 0);
	assert.equal(fake.turnStartRequests.length, 1);
	assert.ok(!('mode' in fake.turnStartRequests[0]!));
	assert.equal(contextResolutions, 1);
	assert.deepEqual(fake.turnStartRequests[0]?.input, [
		{ type: 'context', name: 'Git commit abc1234', content: 'diff --git a/file b/file' },
		{ type: 'text', text: ' Hello from an untitled session' },
	]);
	assert.equal(untitledPane.querySelector('.ash-chat-input-attachment-item'), null);
	assert.equal(sessions.untitledSessions.length, 0);
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	assert.equal(sessions.active?.threadId, 'thread-1');

	assert.equal(
		pane.element.querySelector<HTMLElement>("[role='tabpanel'] .ash-chat")?.dataset.sessionId,
		'session-1',
	);
	assert.equal(
		pane.element.querySelector("[role='tabpanel']")?.getAttribute(
			'aria-labelledby',
		),
		chatTitleContent(pane).querySelector('[role=tab]')?.id,
	);

	pane.dispose();
	dom.window.close();
});

test('the New Chat slash command opens an untitled session', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using contextViewService = new BrowserContextViewService(dom.window.document.body);
	const initialSession = session('session-1', 'thread-1', 'First Chat');
	const fake = fakeApi({ sessions: [initialSession] });
	const services = new InstantiationService();
	services.registerInstance(IConfigurationService, inputResources.add(new WorkbenchConfigurationService()));
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	using sessions = new SessionsManagementService(fake.api);
	using contextKeys = new ContextKeyService();
	using viewDescriptors = new TestViewDescriptorService({
		registry: new WorkbenchViewRegistry(),
	}, contextKeys);
	services.registerInstance(ISessionsManagementService, sessions);
	let focusedView: string | undefined;
	services.registerInstance(IViewsService, {
		openView: async () => undefined,
		focusView: async (viewId: string) => {
			focusedView = viewId;
			return true;
		},
		getViewWithId: () => undefined,
	} as unknown as IViewsService);
	services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	registerTestEditorWindowNavigation(services);
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contextKeys);
	const layout = testLayoutService();
	const contextMenuService = {
		showContextMenu: () => undefined,
	} as unknown as IContextMenuService;
	using paneChat = createChatService(fake.api);
	services.registerInstance(IChatService, paneChat);
	using pane = createSessionChatViewPane(
		dom.window.document.body,
		{
			id: CHAT_VIEW_ID,
			title: 'Chat',
		},
		paneChat,
		sessions,
		menuService,
		contextMenuService,
		contextViewService,
		commands,
		layout,
		unavailableFileService,
		unavailableAccessibleViewService,
		notifications,
		createInputServices(contextViewService, paneChat, menuService, contextMenuService, services),
		inputResources.add(new WorkbenchConfigurationService()),
		inputResources.add(createTestStorage()),
		testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);

	await sessions.initialize();
	await nextTask();

	const input = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input');
	assert.ok(input);
	typeChatText(dom.window, input, '/new');
	assert.equal(pane.element.querySelector("[data-action-id='ash.chat.input.command'] button"), null);
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'Enter',
	}));
	await waitFor(() => sessions.untitledSessions.length === 1);
	assert.equal(chatTitleContent(pane).querySelector('.ash-chat-view-title-label')?.textContent, 'New Chat');
	assert.equal(pane.element.querySelectorAll('.ash-chat').length, 2);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.createThreadRequests.length, 0);
	assert.equal(sessions.untitledSessions.length, 1);
	assert.equal(focusedView, undefined);

	dom.window.close();
});

test('first Turn rejection keeps the prepared session as an input draft', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using contextViewService = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({
		sessions: [],
		createSession: session('session-1', 'thread-1', 'New Chat'),
		startTurnError: () => new Error('First request rejected'),
	});
	const services = new InstantiationService();
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	using sessions = new SessionsManagementService(fake.api);
	using contextKeys = new ContextKeyService();
	using viewDescriptors = new TestViewDescriptorService({
		registry: new WorkbenchViewRegistry(),
	}, contextKeys);
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(IViewsService, {
		openView: async () => undefined,
		focusView: async () => true,
		getViewWithId: () => undefined,
	} as unknown as IViewsService);
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contextKeys);
	const layout = testLayoutService();
	const contextMenuService = {
		showContextMenu: () => undefined,
	} as unknown as IContextMenuService;
	const paneChat = createChatService(fake.api);
	using pane = createSessionChatViewPane(
		dom.window.document.body,
		{
			id: CHAT_VIEW_ID,
			title: 'Chat',
		},
		paneChat,
		sessions,
		menuService,
		contextMenuService,
		contextViewService,
		commands,
		layout,
		unavailableFileService,
		unavailableAccessibleViewService,
		notifications,
		createInputServices(contextViewService, paneChat, menuService, contextMenuService, services),
		inputResources.add(new WorkbenchConfigurationService()),
		inputResources.add(createTestStorage()),
		testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);

	await sessions.initialize();
	await nextTask();

	const input = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input');
	assert.ok(input);
	pane.addContext({
		id: 'failed-commit',
		kind: 'scmHistoryItem',
		name: 'failed commit',
		resolve: async () => ({ name: 'Git commit failed', content: 'change' }),
	});
	typeChatText(dom.window, input, 'failed commit Keep this draft');
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'Enter',
	}));
	await waitFor(() => input.value === 'failed commit Keep this draft'
		&& (pane.element.querySelector('.ash-chat-input-notification-message')?.textContent ?? '').includes('First request rejected'));

	assert.equal(fake.createSessionRequests.length, 1);
	assert.equal(fake.createSessionRequests[0]?.deferCatalog, true);
	assert.equal(fake.turnStartRequests.length, 1);
	assert.equal(sessions.sessions.length, 0);
	assert.equal(sessions.untitledSessions.length, 1);
	assert.equal(pane.element.querySelector('.ash-chat-input-attachments'), null);
	assert.equal(input.value, 'failed commit Keep this draft');
	const draftPane = pane.element.querySelector<HTMLElement>("[role='tabpanel'] .ash-chat");
	assert.equal(draftPane?.dataset.untitledSessionId, sessions.untitledSessions[0]?.untitledSessionId);
	assert.equal(draftPane?.classList.contains('empty'), true);
	assert.equal(draftPane?.classList.contains('has-conversation'), false);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-welcome')?.hidden, false);
	assert.match(pane.element.querySelector<HTMLElement>('.ash-chat-input-notification-message')?.textContent ?? '', /First request rejected/);

	dom.window.close();
});

test('one Session retains one Chat pane while its selected Thread changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using contextViewService = new BrowserContextViewService(dom.window.document.body);
	const multiThreadSession: ISession = copySession(session('session-1', 'thread-1', 'One Chat'), {
		chats: [
			{ threadId: 'thread-1', origin: { type: 'root' }, status: 'active' },
			{
				threadId: 'thread-2',
				origin: {
					type: 'fork',
					parentThreadId: 'thread-1',
					parentSequence: 1,
				},
				status: 'active',
			},
		],
	});
	const api = fakeApi({ sessions: [multiThreadSession] }).api;
	using sessions = new SessionsManagementService(api, {
		...createTestArtifactCatalogService(),
		observeSessionFiles: () => constObservable([{
			id: 'root-report', resource: URI.file('/workspace/report.md'), title: 'Main thread report', contentType: 'text/markdown', createdAt: 1,
			source: { providerId: 'local-agent-host', accountId: null, sessionId: 'session-1', threadId: 'thread-1', itemId: 'report', partId: 'markdown' },
		}]),
	});
	using contextKeys = new ContextKeyService();
	using viewDescriptors = new TestViewDescriptorService({
		registry: new WorkbenchViewRegistry(),
	}, contextKeys);
	using commands = new CommandService(new InstantiationService());
	const menuService = new MenuService(commands, contextKeys);
	const layout = testLayoutService();
	const contextMenuService = {
		showContextMenu: () => undefined,
	} as unknown as IContextMenuService;
	const paneChat = createChatService(api);
	using pane = createSessionChatViewPane(
		dom.window.document.body,
		{
			id: CHAT_VIEW_ID,
			title: 'Chat',
		},
		paneChat,
		sessions,
		menuService,
		contextMenuService,
		contextViewService,
		commands,
		layout,
		unavailableFileService,
		unavailableAccessibleViewService,
		notifications,
		createInputServices(contextViewService, paneChat, menuService, contextMenuService),
		inputResources.add(new WorkbenchConfigurationService()),
		inputResources.add(createTestStorage()),
		testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService,
	);
	dom.window.document.body.append(pane.element);

	await sessions.initialize();
	await nextTask();

	assert.equal(chatTitleContent(pane).querySelectorAll('.ash-chat-view-title-label').length, 1);
	const chatPane = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat');
	assert.ok(chatPane);
	assert.equal(chatPane.dataset.sessionId, 'session-1');
	assert.equal(chatPane.dataset.threadId, 'thread-1');
	const artifacts = chatPane.querySelector<HTMLElement>('.ash-session-artifacts');
	assert.ok(artifacts);
	assert.equal(artifacts.hidden, false);
	assert.equal(artifacts.querySelector('button')?.getAttribute('aria-label'), 'Artifacts (1)');
	const input = chatPane.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input');
	assert.ok(input);
	input.focus();
	assert.strictEqual(dom.window.document.activeElement, input);

	sessions.selectThread('session-1', 'thread-2');
	await nextTask();

	assert.strictEqual(
		pane.element.querySelector('.ash-chat-pane-host .ash-chat'),
		chatPane,
	);
	assert.equal(chatTitleContent(pane).querySelectorAll('.ash-chat-view-title-label').length, 1);
	assert.equal(chatPane.dataset.threadId, 'thread-2');
	assert.equal(artifacts.hidden, true);
	assert.strictEqual(dom.window.document.activeElement, input);
	dom.window.close();
});

test('Chat history selects an active Thread through Quick Pick', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	const api = fakeApi({
		sessions: [
			session('session-1', 'thread-1', 'First Chat'),
			session('session-2', 'thread-2', 'Second Chat'),
		],
	}).api;
	using services = new InstantiationService();
	using storage = createTestStorage();
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IConfigurationService, inputResources.add(new WorkbenchConfigurationService()));
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	using sessions = new SessionsManagementService(api);
	using chat = createChatService(api);
	services.registerInstance(IChatService, chat);
	using contextKeys = new ContextKeyService();
	using quickInput = new TestQuickInputService({
		instantiationService: services,
		container: dom.window.document.body,
		contextKeyService: contextKeys,
	});
	let focusedView: string | undefined;
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	registerTestEditorWindowNavigation(services);
	registerTestChatHistory(services);
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionGroupsService, () => services.createInstance(SessionGroupsService));
	services.registerInstance(IQuickInputService, quickInput);
	services.registerInstance(IViewsService, {
		openView: async () => undefined,
		focusView: async (viewId: string) => {
			focusedView = viewId;
			return true;
		},
		getViewWithId: () => undefined,
	} as unknown as IViewsService);
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(INotificationService, notifications);
	await sessions.initialize();

	const picking = commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
	await nextTask();
	assert.deepEqual(
		currentQuickPickItems(quickInput).map(item => item.label),
		['First Chat', 'Second Chat', 'Load more'],
	);
	const input = dom.window.document.querySelector<HTMLInputElement>(
		'.ash-quick-pick-input input',
	);
	assert.ok(input);
	assert.equal(input.placeholder, 'Select a chat or session');
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'ArrowDown',
	}));
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'Enter',
	}));

	await picking;
	assert.equal(sessions.active?.session.sessionId, 'session-2');
	assert.equal(sessions.active?.threadId, 'thread-2');
	assert.equal(focusedView, CHAT_VIEW_ID);
	assert.equal(
		dom.window.document.querySelector('.ash-quick-pick'),
		null,
	);
});

for (const [locale, wording] of [['en', 'archive'], ['en', 'done'], ['zh-CN', 'archive'], ['zh-CN', 'done']] as const) {
	test(`Chat history More captures the selected branch and separates lifecycle actions (${locale} ${wording})`, async () => {
		initializeTestLocalization(locale);
		try {
			const dom = new JSDOM('<!doctype html><body><button>More</button></body>');
			using domCleanup = toDisposable(() => dom.window.close());
			using services = new InstantiationService();
			using configuration = new WorkbenchConfigurationService({ source: JSON.stringify({ 'chat.experimental.sessionArchiveActionWording': wording }) });
			using storage = createTestStorage();
			const { api } = fakeApi({ sessions: [session('source', 'branch'), session('other', 'foreground')] });
			using sessions = new SessionsManagementService(api);
			using chat = createChatService(api);
			services.registerInstance(IChatService, chat);
			await sessions.initialize();
			const draft = sessions.createNewSession('Unsent draft').composer!;
			using hidden = new Emitter<IQuickInputHideEvent>();
			using triggered = new Emitter<{ item: IQuickPickItem; button: IQuickPickItemButton; anchor: HTMLElement; }>();
			const picker: IQuickPick<IQuickPickItem> = {
				title: undefined, description: undefined, step: undefined, totalSteps: undefined,
				buttons: [], enabled: true, busy: false, contextKey: undefined, ignoreFocusOut: false,
				onWillHide: Event.None, onDispose: Event.None, onDidTriggerButton: Event.None,
				willHide() { }, didHide() { },
				type: QuickInputType.QuickPick, items: [], activeItems: [], selectedItems: [],
				ariaLabel: '', placeholder: '', value: 'Keep search', valueSelection: { start: 0, end: 0 },
				sortByLabel: true, canSelectMany: false, filterValue: value => value,
				onDidHide: hidden.event, onDidTriggerItemButton: triggered.event,
				onDidAccept: Event.None, onDidChangeValue: Event.None, onDidBlur: Event.None, onDidChangeSelection: Event.None,
				show() { }, hide() { hidden.fire({ reason: QuickInputHideReason.Other }); }, focus() { }, accept() { }, toggle() { }, dispose() { },
				[Symbol.dispose]() { this.dispose(); },
			};
			let menu: IContextMenuDelegate | undefined;
			const calls: { id: string; target: unknown; }[] = [];
			services.registerInstance(ISessionsManagementService, sessions);
			services.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
			registerTestEditorWindowNavigation(services);
			registerTestChatHistory(services);
			services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
			services.registerSingleton(ISessionGroupsService, () => services.createInstance(SessionGroupsService));
			services.registerInstance(IConfigurationService, configuration);
			services.registerInstance(IStorageService, storage);
			services.registerInstance(IViewsService, { _serviceBrand: undefined } as IViewsService);
			services.registerInstance(INotificationService, notifications);
			services.registerInstance(IQuickInputService, {
				...quickInputServiceTestControls, input: async () => undefined,
				createQuickPick: <T extends IQuickPickItem>() => picker as IQuickPick<T>,
			});
			services.registerInstance(ICommandService, {
				_serviceBrand: undefined,
				onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
				executeCommand: async <T>(id: string, target: unknown): Promise<T> => { calls.push({ id, target }); return undefined as T; },
			});
			services.registerInstance(IContextMenuService, {
				_serviceBrand: undefined,
				contextMenuStyle: 'system', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
				showContextMenu: delegate => { menu = delegate as IContextMenuDelegate; }, hideContextMenu() { },
			});
			using commands = new CommandService(services);
			const picking = commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
			const items = picker.items.filter((item): item is IQuickPickItem => !('type' in item));
			const source = items.find(item => item.label === 'Session source')!;
			const openMenu = (item: IQuickPickItem): readonly IAction[] => {
				triggered.fire({ item, button: item.buttons!.find(button => button.id === 'more')!, anchor: dom.window.document.querySelector('button')! });
				assert.ok(menu);
				return menu.getActions();
			};
			const actions = openMenu(source);
			assert.deepEqual(actions.map(action => action.id), ['rename', 'fork', Separator.ID, 'archive', 'delete']);
			assert.deepEqual(actions.filter(action => !(action instanceof Separator)).map(action => action.label), locale === 'en'
				? ['Rename', 'Fork', wording === 'archive' ? 'Archive' : 'Mark as Done', 'Delete'] : ['重命名', '分叉', wording === 'archive' ? '归档' : '标记为完成', '删除']);
			sessions.selectThread('other', 'foreground');
			for (const action of actions.filter(action => !(action instanceof Separator))) {
				menu!.onHide?.(false);
				await action.run();
			}
			assert.deepEqual(calls, [
				{ id: 'agentSession.rename', target: 'source' },
				{ id: ForkConversationActionId, target: { sessionId: 'source', threadId: 'branch' } },
				{ id: 'agentSession.archive', target: 'source' },
				{ id: 'agentSession.delete', target: 'source' },
			]);
			const draftItem = items.find(item => item.label === (locale === 'zh-CN' ? 'Unsent draft（草稿）' : 'Unsent draft (draft)'));
			assert.ok(draftItem);
			const draftActions = openMenu(draftItem);
			assert.equal(draftActions.find(action => action.id === 'fork')?.enabled, false);
			menu!.onHide?.(false);
			await draftActions.find(action => action.id === 'delete')!.run();
			assert.deepEqual(calls.at(-1), { id: 'agentSession.delete', target: { untitledSessionId: draft.untitledSessionId } });
			assert.equal(picker.value, 'Keep search');
			picker.hide();
			await picking;
		} finally { resetNlsResolver(); }
	});
}

test('ViewsService resolves, opens, and focuses contributed views', async () => {
	const registry = ViewsRegistry;
	using contextKeys = new ContextKeyService();
	using descriptors = new TestViewDescriptorService({
		registry,
	}, contextKeys);
	let focused = 0;
	let opened = 0;
	const view = {
		element: h(testStorageEnvironment.window.document, 'div'),
		id: CHAT_VIEW_ID,
		paneTitle: 'Chat',
		getProgressIndicator: () => undefined,
		focus: () => { focused++; view.element.focus(); },
		hasFocus: () => view.element.contains(view.element.ownerDocument.activeElement),
		isBodyVisible: () => true,
		setExpanded: () => false,
		isVisible: () => true,
		setVisible: () => undefined,
	};
	view.element.tabIndex = 0;
	testStorageEnvironment.window.document.body.append(view.element);
	using removeView = toDisposable(() => view.element.remove());
	const composite: IPaneComposite = {
		id: CHAT_VIEW_CONTAINER_ID,
		title: 'Chat',
		panes: [],
		onDidFocus: Event.None,
		onDidBlur: Event.None,
		onDidChangeViewVisibility: Event.None,
		onDidAddViews: Event.None,
		onDidRemoveViews: Event.None,
		onDidFocusView: Event.None,
		onDidBlurView: Event.None,
		getId: () => CHAT_VIEW_CONTAINER_ID,
		getTitle: () => 'Chat',
		getControl: () => composite,
		focus: () => view.focus(),
		hasFocus: () => view.hasFocus(),
		isVisible: () => true,
		setVisible: () => undefined,
		getView: (viewId: string) => viewId === CHAT_VIEW_ID ? view : undefined,
		openView: (viewId: string, focus = false) => {
			assert.equal(viewId, CHAT_VIEW_ID);
			if (focus) view.focus();
			opened++;
			return view;
		},
	};
	const { IPaneCompositePartService } = await import('../../../workbench/services/panecomposite/browser/panecomposite.js');
	const { IViewDescriptorService } = await import('../../../workbench/common/views.js');
	using services = new InstantiationService();
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerInstance(IViewDescriptorService, descriptors);
	services.registerInstance(IContextKeyService, contextKeys);
	services.registerInstance(IConfigurationService, inputResources.add(new WorkbenchConfigurationService()));
	services.registerSingleton(IChatEntitlementService, () => services.createInstance(getSingletonServiceDescriptors().find(([id]) => id === IChatEntitlementService)![1]));
	using enablement = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.chatSetup']);
	enablement.advance(WorkbenchPhase.BlockStartup);
	services.registerInstance(IPaneCompositePartService, {
		_serviceBrand: undefined,
		getProgressIndicator: () => undefined,
		onDidPaneCompositeOpen: Event.None,
		onDidPaneCompositeClose: Event.None,
		getOrCreatePaneComposite: id => { assert.equal(id, CHAT_VIEW_CONTAINER_ID); return composite; },
		openPaneComposite: async id => { assert.equal(id, CHAT_VIEW_CONTAINER_ID); return composite; },
		getActivePaneComposite: () => composite,
		getPartId: () => 'auxiliarybar',
		hideActivePaneComposite() { },
		getLastActivePaneCompositeId: () => CHAT_VIEW_CONTAINER_ID,
	} as import('../../../workbench/services/panecomposite/browser/panecomposite.js').IPaneCompositePartService);
	using service = services.createInstance(ViewsService);

	assert.equal(service.getViewWithId(CHAT_VIEW_ID), view);
	assert.equal(opened, 0);
	assert.equal(await service.focusView(CHAT_VIEW_ID), true);
	assert.equal(opened, 1);
	assert.equal(focused, 1);
	assert.equal(await service.openView('missing'), null);
});

test('SessionsManagementService restores and creates active Threads', async () => {
	const initialSession = session('session-1', 'thread-1');
	const createdSession = session('session-2');
	const attachedSession = session('session-2', 'thread-2');
	const api = fakeApi({
		sessions: [initialSession],
		createSession: createdSession,
		createThread: {
			session: attachedSession,
			threadId: 'thread-2',
		},
	}).api;
	using service = new SessionsManagementService(api);

	await service.initialize();
	assert.equal(service.active?.threadId, 'thread-1');
	assert.equal(service.active?.session.title.get(), 'Session session-1');

	const active = await service.startNewSession('Another');
	assert.equal(active.threadId, 'thread-2');
	assert.equal(service.sessions[0].sessionId, 'session-2');
	assert.equal(service.state, 'ready');
});

test('SessionsManagementService archives a Session and selects the next active one', async () => {
	const first = session('session-1', 'thread-1');
	const second = session('session-2', 'thread-2');
	const fake = fakeApi({ sessions: [first, second] });
	using service = new SessionsManagementService(fake.api);

	await service.initialize();
	await service.archiveSession('session-1');

	assert.deepEqual(
		fake.archiveRequests.map(({ sessionId }) => ({ sessionId })),
		[{ sessionId: 'session-1' }],
	);
	assert.equal(
		service.sessions.find(({ sessionId }) => sessionId === 'session-1')
			?.isArchived.get(),
		true,
	);
	assert.equal(service.active?.session.sessionId, 'session-2');
	assert.equal(service.active?.threadId, 'thread-2');
	assert.equal(service.state, 'ready');
});

test('SessionsManagementService permits an empty selection when no durable Session remains', async () => {
	const onlySession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [onlySession] });
	using service = new SessionsManagementService(fake.api);

	await service.initialize();
	await service.archiveSession('session-1');

	assert.equal(service.active, undefined);
	assert.equal(service.untitledSessions.length, 0);
	assert.equal(service.activeUntitledSession, undefined);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.createThreadRequests.length, 0);
});

test('SessionsManagementService selects another untitled session and permits the last one to be discarded', async () => {
	const fake = fakeApi();
	using service = new SessionsManagementService(fake.api);

	await service.initialize();
	assert.equal(service.untitledSessions.length, 0);
	const initialSession = service.createNewSession().composer!;
	const nextSession = service.createNewSession().composer!;

	service.discardUntitledSession(nextSession.untitledSessionId);
	assert.equal(service.activeUntitledSession?.untitledSessionId, initialSession.untitledSessionId);

	service.discardUntitledSession(initialSession.untitledSessionId);
	assert.equal(service.untitledSessions.length, 0);
	assert.equal(service.activeUntitledSession, undefined);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.createThreadRequests.length, 0);
});

test('SessionsManagementService writes the default without replacing existing Session models', async () => {
	const firstModel = { provider: 'openai', model: 'first' };
	const secondModel = { provider: 'openai', model: 'second' };
	const fake = fakeApi({
		sessions: [
			copySession(session('session-1', 'thread-1'), { model: firstModel }),
			copySession(session('session-2', 'thread-2'), { model: secondModel }),
		],
	});
	using service = new SessionsManagementService(fake.api);
	await service.initialize();
	const model: ModelRef = { provider: 'openai', model: 'gpt-session' };

	await service.setModel(model);

	assert.deepEqual(service.sessions.map(value => value.model.get()), [firstModel, secondModel]);
	assert.deepEqual(service.active?.session.model.get(), firstModel);
	assert.deepEqual(fake.modelRequests.map(request => request.model), [model]);
});

test('ChatWidgetModel applies backend-assembled transcript entries', async () => {
	const activeSession = session('session-1', 'thread-1');
	let currentThread = thread();
	const fake = fakeApi({
		sessions: [activeSession],
		thread: () => currentThread,
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: {
			session: activeSession,
			threadId: 'thread-1',
		},
	}, sessions);

	await model.initialize();
	fake.emit({
		method: 'session/thread/transcript/update',
		params: {
			sessionId: 'session-1',
			threadId: 'thread-1',
			durableSequence: 1,
			revision: 2,
			changes: [{
				type: 'upsert',
				entry: {
					type: 'item',
					entryId: 'item:item-1',
					turnId: 'turn-1',
					transient: true,
					item: { type: 'agentMessage', itemId: 'item-1', turnId: 'turn-1', text: 'Hello' },
				},
			}],
		},
	});

	assert.deepEqual(model.items.map((item) => item.text), ['Hello']);
	assert.equal(model.items[0].transient, true);

	currentThread = thread('Hello');
	fake.emit({
		method: 'session/thread/update',
		params: {
			sessionId: 'session-1',
			threadId: 'thread-1',
			durableSequence: 4,
			update: {
				type: 'committed',
				event: {
					type: 'itemCompleted',
					threadId: 'thread-1',
					turnId: 'turn-1',
					item: currentThread.turns[0].items[0],
				},
			},
		},
	});
	await nextTask();

	assert.deepEqual(model.items.map((item) => item.text), ['Hello']);
	assert.equal(model.items[0].transient, false);
	assert.equal(model.thread?.sequence, 4);
});

test('ChatWidgetModel projects and refreshes the canonical durable Turn plan', async () => {
	const activeSession = session('session-1', 'thread-1');
	let currentThread: Thread = {
		...thread(),
		sequence: 3,
		turns: [{
			turnId: 'turn-1',
			status: 'running',
			kind: 'coding',
			toolMode: 'direct',
			approvalMode: 'manual',
			usage: emptyUsage(),
			items: [],
			plan: {
				explanation: 'Implement S3',
				steps: [
					{ step: 'Implement', status: 'inProgress' },
					{ step: 'Verify', status: 'pending' },
				],
			},
		}],
	};
	const fake = fakeApi({ sessions: [activeSession], thread: () => currentThread });
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: { session: activeSession, threadId: 'thread-1' },
	}, sessions);

	await model.initialize();
	assert.equal(model.items[0]?.id, 'turn-plan:turn-1');
	assert.match(model.items[0]?.text ?? '', /In progress:\*\* Implement/);

	currentThread = {
		...currentThread,
		sequence: 4,
		turns: [{
			...currentThread.turns[0],
			plan: {
				explanation: 'Implementation complete',
				steps: [
					{ step: 'Implement', status: 'completed' },
					{ step: 'Verify', status: 'inProgress' },
				],
			},
		}],
	};
	fake.emit({
		method: 'session/thread/update',
		params: {
			sessionId: 'session-1',
			threadId: 'thread-1',
			durableSequence: 4,
			update: {
				type: 'committed',
				event: {
					type: 'planUpdated',
					threadId: 'thread-1',
					turnId: 'turn-1',
					plan: currentThread.turns[0].plan!,
				},
			},
		},
	});
	await nextTask();

	assert.equal(model.items.length, 1);
	assert.match(model.items[0]?.text ?? '', /\[x\] Implement/);
	assert.match(model.items[0]?.text ?? '', /In progress:\*\* Verify/);
});

test('ChatWidgetModel mechanically clears and replaces transient transcript entries', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({
		sessions: [activeSession],
		thread: () => thread(),
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: {
			session: activeSession,
			threadId: 'thread-1',
		},
	}, sessions);

	await model.initialize();
	let transcriptRevision = 1;
	const emitChanges = (
		changes: Extract<ServerNotification, { method: 'session/thread/transcript/update'; }>['params']['changes'],
		revision = ++transcriptRevision,
	): void => {
		fake.emit({
			method: 'session/thread/transcript/update',
			params: {
				sessionId: 'session-1',
				threadId: 'thread-1',
				durableSequence: 1,
				revision,
				changes,
			},
		});
	};
	const item = (itemId: string) => ({
		type: 'upsert' as const,
		entry: {
			type: 'item' as const,
			entryId: `item:${itemId}`,
			turnId: 'turn-1',
			transient: true,
			item: { type: 'agentMessage' as const, itemId, turnId: 'turn-1', text: itemId },
		},
	});

	emitChanges([item('old-item')]);
	assert.deepEqual(model.items.map((item) => item.text), ['old-item']);
	const append = (entryId: string, revision: number) => fake.emit({
		method: 'session/thread/transcript/textAppend',
		params: {
			sessionId: 'session-1', threadId: 'thread-1', durableSequence: 1, revision,
			streamCursor: { streamInstanceId: 'stream-1', sequence: revision }, entryId, text: ' 世界'
		},
	});
	append('item:old-item', ++transcriptRevision);
	append('item:old-item', transcriptRevision);
	assert.deepEqual(model.items.map(item => item.text), ['old-item 世界']);
	emitChanges([{ type: 'clearTransient' }]);
	assert.equal(model.items.length, 0);

	// A queue reset can be followed by an append to the discarded item.
	append('item:old-item', transcriptRevision + 1);
	await nextTask();
	assert.equal(model.items.length, 0);

	emitChanges([item('new-item')]);
	assert.deepEqual(model.items.map((item) => item.text), ['new-item']);
	emitChanges([item('duplicate-is-ignored')], transcriptRevision);
	assert.deepEqual(model.items.map((item) => item.text), ['new-item']);
	emitChanges([item('gap-is-ignored')], transcriptRevision + 2);
	await nextTask();
	assert.deepEqual(model.items.map((item) => item.text), ['new-item']);
	emitChanges([{ type: 'clearTransient' }], transcriptRevision + 3);
	assert.equal(model.items.length, 0);
});

test('ChatWidgetModel projects a durable Turn failure into the conversation', async () => {
	const activeSession = session('session-1', 'thread-1');
	const failedThread: Thread = {
		advisor: { type: 'default' },
		agentId: 'agent-1',
		origin: { type: 'root' },
		hookRuns: [],
		referenceCost: { knownAmounts: [], complete: true },
		sessionId: 'session-1',
		threadId: 'thread-1',
		title: 'Main',
		status: 'active',
		sequence: 3,
		usage: emptyUsage(),
		turns: [{
			turnId: 'turn-1',
			status: 'failed',
			kind: 'coding',
			toolMode: 'direct',
			approvalMode: 'manual',
			usage: emptyUsage(),
			items: [],
			error: {
				code: 'providerAuth',
				message: 'Model provider authentication failed',
				retryable: false,
			},
		}],
	};
	const fake = fakeApi({ sessions: [activeSession], thread: () => failedThread });
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: { session: activeSession, threadId: 'thread-1' },
	}, sessions);

	await model.initialize();

	assert.deepEqual(model.items, [{
		id: 'turn-error:turn-1',
		type: 'turnError',
		text: 'Model provider authentication failed',
		transient: false,
		isError: true,
		label: 'Authentication',
		detail: 'Choose a model with working credentials before sending another message.',
		errorCode: 'providerAuth',
		action: { type: 'chooseModel', label: 'Choose another model' },
		secondaryAction: undefined,
	}]);
	assert.equal(model.state, 'ready');
});

test('Turn error presentation is selected only from the stable error code', () => {
	const message = 'same opaque message';
	const cases: readonly { readonly code: TurnError['code']; readonly retryable: boolean; }[] = [
		{ code: 'modelInvocationFailed', retryable: true },
		{ code: 'contextOverflow', retryable: true },
		{ code: 'providerAuth', retryable: false },
		{ code: 'invalidRequest', retryable: false },
		{ code: 'invalidResponse', retryable: true },
		{ code: 'completionPersistenceFailed', retryable: true },
		{ code: 'interactionDeadlineElapsed', retryable: true },
		{ code: 'toolRepetition', retryable: false },
		{ code: 'usageLimited', retryable: false },
		{ code: 'worktreeCaptureFailed', retryable: true },
	];

	assert.deepEqual(cases.map(({ code, retryable }) => {
		const item = chatTurnErrorListItem(failedTurn(code, retryable, message));
		return { code: item?.errorCode, label: item?.label, action: item?.action?.type, message: item?.text };
	}), [
		{ code: 'modelInvocationFailed', label: 'Model error', action: 'retry', message },
		{ code: 'contextOverflow', label: 'Context limit', action: 'startNewChat', message },
		{ code: 'providerAuth', label: 'Authentication', action: 'chooseModel', message },
		{ code: 'invalidRequest', label: 'Invalid request', action: 'revise', message },
		{ code: 'invalidResponse', label: 'Invalid response', action: 'retry', message },
		{ code: 'completionPersistenceFailed', label: 'Save failed', action: 'retry', message },
		{ code: 'interactionDeadlineElapsed', label: 'Interaction expired', action: 'retry', message },
		{ code: 'toolRepetition', label: 'Repeated tool failure', action: 'revise', message },
		{ code: 'usageLimited', label: 'Usage limit', action: 'chooseModel', message },
		{ code: 'worktreeCaptureFailed', label: 'Worktree capture failed', action: 'retry', message },
	]);
});

test('saved model configuration errors use desktop recovery copy without changing opaque provider errors', () => {
	const missing = 'Configure the model context window in /config before sending a message.';
	const invalid = 'Adjust the context window, output limit, or compaction threshold in /config to leave room for input.';
	for (const message of [missing, invalid, 'Model or provider configuration is missing or invalid']) {
		const item = chatTurnErrorListItem(failedTurn('modelConfiguration', false, message));
		assert.ok(item);
		assert.notEqual(item.text, message);
		assert.doesNotMatch(item.text, /\/config/);
		assert.equal(item.secondaryAction?.type, 'openModelSettings');
	}
	assert.equal(chatTurnErrorListItem(failedTurn('invalidRequest', false, missing))?.text, missing);
});

test('ChatWidgetModel rebuilds error actions from canonical Thread state after refresh and reconnect', async () => {
	const activeSession = session('session-1', 'thread-1');
	let currentThread = threadWithFailure('providerAuth', false);
	const fake = fakeApi({ sessions: [activeSession], thread: () => currentThread });
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: { session: activeSession, threadId: 'thread-1' },
	}, sessions);
	await model.initialize();

	currentThread = threadWithFailure('toolRepetition', false, 4);
	fake.emit({
		method: 'session/thread/update',
		params: {
			sessionId: 'session-1',
			threadId: 'thread-1',
			durableSequence: currentThread.sequence,
			update: {
				type: 'committed',
				event: {
					type: 'turnFailed',
					threadId: 'thread-1',
					turnId: 'turn-1',
					error: currentThread.turns[0]!.error!,
				},
			},
		},
	});
	await waitFor(() => model.items[0]?.errorCode === 'toolRepetition');
	assert.equal(model.items[0]?.action?.type, 'revise');

	currentThread = threadWithFailure('usageLimited', false, 5);
	fake.emitReady();
	await waitFor(() => model.items[0]?.errorCode === 'usageLimited');
	assert.equal(model.items[0]?.action?.type, 'chooseModel');
});

test('ChatWidgetModel retries only the latest retryable failed Turn as a new visible Turn', async () => {
	const activeSession = session('session-1', 'thread-1');
	const failedThread = threadWithFailure('modelInvocationFailed', true);
	const fake = fakeApi({ sessions: [activeSession], thread: () => failedThread });
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(createChatService(fake.api), {
		kind: 'session',
		active: { session: activeSession, threadId: 'thread-1' },
	}, sessions);
	await model.initialize();

	await model.retryFailedTurn('turn-1');

	assert.deepEqual(fake.turnStartRequests.map(({ expectedSequence, input }) => ({ expectedSequence, input })), [{
		expectedSequence: failedThread.sequence,
		input: [{ type: 'text', text: 'Try again.' }],
	}]);
	await assert.rejects(model.retryFailedTurn('older-turn'), /Only the latest retryable failed Turn/);
});

interface FakeOptions {
	readonly agents?: readonly { readonly name: string; readonly description: string; readonly sourceId: string; }[];
	readonly agentListFails?: () => boolean;
	readonly sessions?: readonly ISession[];
	readonly createSession?: ISession;
	readonly createSessionError?: Error;
	readonly startTurnError?: () => Error | undefined;
	readonly createThread?: {
		readonly session: ISession;
		readonly threadId: string;
	};
	readonly thread?: () => Thread;
	readonly slashCommands?: Awaited<ReturnType<IAppServerApi['getSlashCommands']>>;
	readonly skills?: readonly {
		readonly id: { readonly source: string; readonly name: string; };
		readonly description: string;
		readonly contentDigest: string;
		readonly enabled: boolean;
		readonly compatible: boolean;
	}[];
	readonly models?: readonly {
		readonly model: ModelRef;
		readonly displayName: string;
		readonly contextWindow?: number | null;
		readonly supportedReasoningEfforts?: ModelCatalogEntry['supportedReasoningEfforts'];
		readonly defaultReasoningEffort?: ModelCatalogEntry['defaultReasoningEffort'];
		readonly effectiveReasoningEffort?: import('../../../platform/models/common/agentModels.js').ModelReasoningEffort;
	}[];
	readonly configuredProviders?: readonly string[];
	readonly providers?: readonly ModelProviderCredentialStatus[];
	readonly readModelAvailability?: IWorkbenchHost['model']['readModelAvailability'];
	readonly providerModels?: Readonly<Record<string, readonly { readonly model: ModelRef; readonly displayName: string; }[]>>;
	readonly advisorDefault?: { readonly model: ModelRef; readonly enabled: boolean; readonly maxCalls: number; readonly maxOutputTokens: number; };
}

function createTestStorage(): InstanceType<typeof BrowserStorageService> {
	const environment = new JSDOM('', { url: 'https://ash.test' });
	storageResources.add(toDisposable(() => environment.window.close()));
	return new BrowserStorageService({ ownerWindow: environment.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
}

const modelServices = new WeakMap<IChatService, ILanguageModelsService>();
const configurationServices = new WeakMap<IChatService, WorkbenchConfigurationService>();
const chatStorages = new WeakMap<IChatService, IStorageService>();
const skillServices = new WeakMap<IChatService, IAppServerSkillApi>();
function modelsFor(chat: IChatService): ILanguageModelsService {
	return modelServices.get(chat)!;
}
function createWidgetModel(chat: IChatService, selection: import('../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js').ChatWidgetSelection, sessions: ISessionsManagementService, execution?: IAgentExecutionSettingsService, configuration?: WorkbenchConfigurationService): ChatWidgetModel {
	if (selection.kind === 'session' && sessions instanceof SessionsManagementService) sessions.provider.catalog.publishCreated(selection.active.session);
	const services = inputResources.add(new InstantiationService());
	services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
	services.registerInstance(ICommandService, inputResources.add(new CommandService(services)));
	services.registerInstance(IContextKeyService, inputResources.add(new ContextKeyService()));
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerInstance(IAgentExecutionSettingsService, execution ?? { onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IAppServerSkillApi, skillServices.get(chat)!);
	services.registerInstance(IConfigurationService, configuration ?? configurationServices.get(chat) ?? inputResources.add(new WorkbenchConfigurationService()));
	services.registerInstance(IStorageService, chatStorages.get(chat)!);
	services.registerInstance(IChatService, chat);
	services.registerInstance(ISessionsManagementService, sessions);
	return services.createInstance(ChatWidgetModel, { selection });
}
function createChatService(api: IWorkbenchHost, configurationService?: WorkbenchConfigurationService, storageService?: InstanceType<typeof BrowserStorageService>): ChatService {
	const storage = storageService ?? createTestStorage();
	if (!storageService) testStorages.push(storage);
	const services = inputResources.add(new InstantiationService());
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	registerChatBackend(services, api, IConfigurationService);
	services.registerInstance(IAccountService, inputResources.add(new AppServerAccountService(api.accounts, api.events)));
	const configuration = configurationService ?? inputResources.add(new WorkbenchConfigurationService());
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(ILanguageModelsConfigurationService, inputResources.add(services.createInstance(LanguageModelsConfigurationService, ChatModelPreferences)));
	const chat = services.createInstance(ChatService);
	chatByHost.set(api, chat);
	configurationServices.set(chat, configuration);
	chatStorages.set(chat, storage);
	modelServices.set(chat, inputResources.add(services.createInstance(LanguageModelsService)));
	skillServices.set(chat, api.skills);
	return chat;
}

function registerChatBackend(services: InstantiationService, api: IWorkbenchHost, omitted?: unknown, configuration?: WorkbenchConfigurationService): void {
	if (omitted !== IConfigurationService) { services.registerInstance(IConfigurationService, configuration ?? inputResources.add(new WorkbenchConfigurationService())); }
	if (omitted !== IAgentModelsService) { services.registerInstance(IAgentModelsService, api.model); }
	services.registerInstance(IAgentConnection, api);
	if (omitted !== IAppServerApi) { services.registerInstance(IAppServerApi, api.appServer); }
	if (omitted !== IAgentSessionService) { services.registerInstance(IAgentSessionService, api.session); }
	if (omitted !== IAgentThreadService) { services.registerInstance(IAgentThreadService, api.thread); }
	if (omitted !== IAgentTurnService) { services.registerInstance(IAgentTurnService, api.turn); }
	if (omitted !== ITurnChangesApi) { services.registerInstance(ITurnChangesApi, api.turnChanges); }
	if (omitted !== IAppServerSkillApi) { services.registerInstance(IAppServerSkillApi, api.skills); }
	if (omitted !== IServerEventApi) { services.registerInstance(IServerEventApi, api.events); }
	if (omitted !== IAgentExecutionSettingsService) { services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } }); }
}

test('Chat backend assembly consumes domain events without a raw protocol event service', () => {
	const fake = fakeApi();
	using services = new InstantiationService();
	registerChatBackend(services, fake.api, IServerEventApi);
	using chat = services.createInstance(ChatService);
	let queues = 0;
	using listener = chat.onDidChangeQueue(() => queues++);
	fake.emit({ method: 'queue/changed', params: {} });
	assert.equal(queues, 1);
});

for (const dependency of [IAgentModelsService, IAgentSessionService, IAgentThreadService, IAgentTurnService, ITurnChangesApi, IAppServerApi, IConfigurationService]) {
	test(`Chat rejects missing ${dependency.description} before allocating listeners`, () => {
		using services = new InstantiationService();
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		registerChatBackend(services, fakeApi().api, dependency);
		assert.throws(() => services.createInstance(ChatService), { message: `Unknown service: ${dependency.description}` });
	});
}

test('a late subscription and release from the old connection cannot replace or release a restored Thread', async () => {
	const fake = fakeApi();
	using connection = new Emitter<AppServerConnectionState>();
	let generation = 1;
	const pending = new DeferredPromise<Awaited<ReturnType<typeof fake.api.thread.subscribe>>>();
	let subscribing = 0;
	const released: string[] = [];
	using chat = createChatService({
		...fake.api,
		appServer: { ...fake.api.appServer, get connectionGeneration() { return generation; }, onConnectionState: listener => connection.event(listener) },
		thread: {
			...fake.api.thread,
			subscribe: params => ++subscribing === 1 ? pending.p : fake.api.thread.subscribe(params),
			unsubscribe: async ({ threadId }) => { released.push(threadId); },
		},
	});
	const owner = {};
	const old = chat.subscribeThread('session-1', 'thread-1', 0, owner);
	const rejected = assert.rejects(old, isCancellationError);
	const closing = chat.unsubscribeThread('session-1', 'thread-1', owner);
	connection.fire('crashed');
	generation++;
	connection.fire('ready');
	await chat.subscribeThread('session-1', 'thread-1', 0, owner);
	await pending.complete(await fake.api.thread.subscribe({ sessionId: 'session-1', threadId: 'thread-1', afterSequence: 0 }));
	await rejected;
	await closing;
	assert.deepEqual(released, []);
	await chat.unsubscribeThread('session-1', 'thread-1', owner);
	assert.deepEqual(released, ['thread-1']);
});

test('disposing Chat releases each shared Thread subscription once', async () => {
	const fake = fakeApi();
	const released: string[] = [];
	const chat = createChatService({ ...fake.api, thread: { ...fake.api.thread, unsubscribe: async ({ threadId }) => { released.push(threadId); } } });
	try {
		await chat.subscribeThread('session-1', 'thread-1', 0, {});
		await chat.subscribeThread('session-1', 'thread-1', 0, {});
		await chat.subscribeThread('session-1', 'thread-2', 0, {});
	} finally { chat.dispose(); }
	await waitFor(() => released.length === 2);
	assert.deepEqual(released.sort(), ['thread-1', 'thread-2']);
});

for (const reconnect of [false, true]) {
	test(`disposing Chat during subscription only releases its own connection (reconnect: ${reconnect})`, async () => {
		const fake = fakeApi();
		const pending = new DeferredPromise<Awaited<ReturnType<typeof fake.api.thread.subscribe>>>();
		const released: string[] = [];
		const chat = createChatService({
			...fake.api,
			thread: {
				...fake.api.thread,
				subscribe: () => pending.p,
				unsubscribe: async ({ threadId }) => { released.push(threadId); }
			}
		});
		const subscribing = chat.subscribeThread('session-1', 'thread-1', 0, {});
		const rejected = assert.rejects(subscribing, isCancellationError);
		chat.dispose();
		if (reconnect) fake.emitReady();
		await pending.complete(await fake.api.thread.subscribe({ sessionId: 'session-1', threadId: 'thread-1', afterSequence: 0 }));
		await rejected;
		await Promise.resolve();
		if (!reconnect) await waitFor(() => released.length === 1);
		assert.deepEqual(released, reconnect ? [] : ['thread-1']);
	});
}

test('release skips a stopped connection even when its old listener has been disposed', async () => {
	const fake = fakeApi();
	const released: string[] = [];
	let state: AppServerConnectionState = 'ready';
	using chat = createChatService({
		...fake.api,
		appServer: { ...fake.api.appServer, getConnectionState: async () => state },
		thread: { ...fake.api.thread, unsubscribe: async ({ threadId }) => { released.push(threadId); } },
	});
	const owner = {};
	await chat.subscribeThread('session-1', 'thread-1', 0, owner);
	state = 'stopped';
	await chat.unsubscribeThread('session-1', 'thread-1', owner);
	assert.deepEqual(released, []);
});

for (const disconnect of [false, true]) {
	test(`release preserves active failures but accepts connection closure during cleanup (disconnect: ${disconnect})`, async () => {
		const fake = fakeApi();
		let state: AppServerConnectionState = 'ready';
		using chat = createChatService({
			...fake.api,
			appServer: { ...fake.api.appServer, getConnectionState: async () => state },
			thread: { ...fake.api.thread, unsubscribe: async () => { if (disconnect) state = 'stopped'; throw new Error('release failed'); } },
		});
		const owner = {};
		await chat.subscribeThread('session-1', 'thread-1', 0, owner);
		const closing = chat.unsubscribeThread('session-1', 'thread-1', owner);
		if (disconnect) await closing;
		else await assert.rejects(closing, /release failed/);
	});
}

test('release retains an owner acquired while checking connection readiness', async () => {
	const fake = fakeApi();
	const checking = new DeferredPromise<AppServerConnectionState>();
	const started = new DeferredPromise<void>();
	const released: string[] = [];
	using chat = createChatService({
		...fake.api,
		appServer: { ...fake.api.appServer, getConnectionState: () => { void started.complete(); return checking.p; } },
		thread: { ...fake.api.thread, unsubscribe: async ({ threadId }) => { released.push(threadId); } },
	});
	const first = {}, second = {};
	await chat.subscribeThread('session-1', 'thread-1', 0, first);
	const closing = chat.unsubscribeThread('session-1', 'thread-1', first);
	await started.p;
	await chat.subscribeThread('session-1', 'thread-1', 0, second);
	await checking.complete('ready');
	await closing;
	assert.deepEqual(released, []);
	await chat.unsubscribeThread('session-1', 'thread-1', second);
	assert.deepEqual(released, ['thread-1']);
});

test('closing one conversation owner retains another owner across repeated subscriptions', async () => {
	const fake = fakeApi();
	const released: string[] = [];
	using chat = createChatService({ ...fake.api, thread: { ...fake.api.thread, unsubscribe: async ({ threadId }) => { released.push(threadId); } } });
	const chatOwner = {};
	const codeOwner = {};
	await chat.subscribeThread('session-1', 'thread-1', 0, chatOwner);
	await chat.subscribeThread('session-1', 'thread-1', 0, codeOwner);
	await chat.subscribeThread('session-1', 'thread-1', 0, codeOwner);
	await chat.unsubscribeThread('session-1', 'thread-1', codeOwner);
	assert.deepEqual(released, []);
	await chat.unsubscribeThread('session-1', 'thread-1', chatOwner);
	assert.deepEqual(released, ['thread-1']);
});

test('closing during subscription waits for the request before releasing the backend', async () => {
	const fake = fakeApi();
	const pending = new DeferredPromise<Awaited<ReturnType<typeof fake.api.thread.subscribe>>>();
	const released: string[] = [];
	using chat = createChatService({
		...fake.api, thread: {
			...fake.api.thread,
			subscribe: () => pending.p,
			unsubscribe: async ({ threadId }) => { released.push(threadId); },
		}
	});
	const owner = {};
	const subscribing = chat.subscribeThread('session-1', 'thread-1', 0, owner);
	const closing = chat.unsubscribeThread('session-1', 'thread-1', owner);
	assert.deepEqual(released, []);
	await pending.complete(await fake.api.thread.subscribe({ sessionId: 'session-1', threadId: 'thread-1', afterSequence: 0 }));
	await subscribing;
	await closing;
	assert.deepEqual(released, ['thread-1']);
});

test('Chat service retains Agent identity and branch origin when reading a Thread', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	const read = await chat.readThread('session-1', 'thread-1');
	assert.equal(read.thread.agentId, 'agent-1');
	assert.deepEqual(read.thread.origin, { type: 'root' });
});

test('Chat service preserves complete transcript items from reads and updates', async () => {
	const items: Thread['turns'][number]['items'] = [
		{ type: 'reasoning', itemId: 'reasoning-1', turnId: 'turn-1', text: 'Checking', state: [{ scope: 'provider/model', item: { id: 'encrypted-state' } }] },
		{
			type: 'toolCall', itemId: 'call-1', turnId: 'turn-1', toolCallId: 'tool-1', name: 'shell', argumentsJson: '{}',
			binding: {
				registryGeneration: 3, definitionDigest: 'digest', sourceChain: [{ type: 'product', component: 'shell' }],
				activity: { type: 'run' }, caller: { type: 'direct' },
			},
		},
		{
			type: 'toolResult', itemId: 'result-1', turnId: 'turn-1', toolCallId: 'tool-1', text: 'Done', isError: false,
			content: [{ type: 'text', text: 'Done' }, { type: 'imageUrl', url: 'https://example.test/image.png', detail: 'high' }],
		},
	];
	const original = thread('Done');
	const currentThread: Thread = { ...original, turns: original.turns.map(turn => ({ ...turn, items })) };
	const fake = fakeApi({ thread: () => currentThread });
	using chat = createChatService(fake.api);
	const read = await chat.readThread('session-1', 'thread-1');
	assert.deepEqual(read.thread.turns[0].items, items);
	assert.deepEqual(read.transcript.entries.map(entry => entry.type === 'item' ? entry.item : undefined), items);

	const updates: ThreadTranscriptUpdateEnvelope[] = [];
	using listener = chat.onDidUpdateThreadTranscript(update => updates.push(update));
	fake.emit({
		method: 'session/thread/transcript/update',
		params: {
			sessionId: 'session-1', threadId: 'thread-1', durableSequence: 4, revision: 5,
			changes: items.map(item => ({ type: 'upsert' as const, entry: { type: 'item' as const, entryId: `item:${item.itemId}`, turnId: item.turnId, item, transient: false } })),
		},
	});
	assert.deepEqual(updates[0]?.changes.map(change => change.type === 'upsert' && change.entry.type === 'item' ? change.entry.item : undefined), items);
});

test('Chat service accepts committed fork-history import notifications', () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	const updates: ThreadUpdateEnvelope[] = [];
	using listener = chat.onDidUpdateThread(update => updates.push(update));

	fake.emit({
		method: 'session/thread/update',
		params: {
			sessionId: 'session-1',
			threadId: 'thread-1',
			durableSequence: 2,
			update: {
				type: 'committed',
				event: {
					type: 'forkHistoryImported',
					threadId: 'thread-1',
					sourceThreadId: 'thread-source',
					sourceSequence: 7,
					turns: [],
				},
			},
		},
	});

	assert.deepEqual(updates, [{
		sessionId: 'session-1',
		threadId: 'thread-1',
		durableSequence: 2,
		streamCursor: undefined,
		update: { type: 'committed', event: { type: 'forkHistoryImported' } },
	}]);
});

test('Chat service projects unique enabled Skills and submits the exact pinned reference', async () => {
	const commit = {
		id: { source: 'user:skill-source:test', name: 'commit' },
		sourceKind: 'user' as const,
		description: 'Draft a commit message',
		contentDigest: 'sha256:commit',
		enabled: true,
		compatible: true,
	};
	const fake = fakeApi({
		skills: [
			commit,
			{ ...commit, id: { source: 'workspace:disabled-commit', name: 'commit' }, enabled: false },
			{ ...commit, id: { source: 'workspace:one', name: 'duplicate' } },
			{ ...commit, id: { source: 'workspace:two', name: 'duplicate' } },
			{ ...commit, id: { source: 'workspace:disabled', name: 'disabled' }, enabled: false },
		]
	});
	using chat = createChatService(fake.api);

	const selectors = toSkillSelectors((await fake.api.skills.list('cached', 'session-1')).skills);

	assert.deepEqual(selectors, [{
		hidden: false,
		name: 'commit',
		description: 'Draft a commit message',
		source: 'user:skill-source:test',
		skill: {
			id: { source: 'user:skill-source:test', name: 'commit' },
			version: { type: 'pinnedDigest', digest: 'sha256:commit' },
		},
	}]);
	await chat.startTurn({ sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: '$commit staged changes', skills: [selectors[0]!.skill] });
	assert.deepEqual(fake.turnStartRequests[0]?.input, [
		{ type: 'skill', skill: selectors[0]!.skill },
		{ type: 'text', text: '$commit staged changes' },
	]);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} reads Session Skills directly and rejects superseded catalog replies`, async () => {
		const fake = fakeApi();
		using changed = new Emitter<void>();
		const pending: DeferredPromise<Awaited<ReturnType<IAppServerSkillApi['list']>>>[] = [];
		const scopes: (string | undefined)[] = [];
		const catalog = (name: string) => ({ generation: 1, skills: [{ id: { source: 'directory:skill-source:test', name }, sourceKind: 'directory' as const, description: name, contentDigest: `sha256:${name}`, enabled: true, compatible: true }] });
		const api: IWorkbenchHost = {
			...fake.api, skills: {
				...fake.api.skills, onDidChangeSkills: changed.event, list: async (_reload, sessionId) => {
					scopes.push(sessionId);
					if (scopes.length === 1) return catalog('initial');
					const request = new DeferredPromise<Awaited<ReturnType<IAppServerSkillApi['list']>>>();
					pending.push(request);
					return request.p;
				}
			}
		};
		using chat = createChatService(api);
		using sessions = new SessionsManagementService(api);
		using services = new InstantiationService();
		using commands = new CommandService(services);
		services.registerInstance(ICommandService, commands);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		services.registerInstance(IAppServerSkillApi, api.skills);
		services.registerInstance(ILanguageModelsService, modelsFor(chat));
		services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
		using configuration = new WorkbenchConfigurationService();
		using storage = createTestStorage();
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IStorageService, storage);
		using preferences = services.createInstance(NativeChatModelPreferencesService);
		services.registerInstance(INativeChatModelPreferences, preferences);
		const selection = { kind: 'session' as const, active: { session: session('session-1'), threadId: 'thread-1' } };
		services.registerInstance(IContextKeyService, inputResources.add(new ContextKeyService()));
		services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
		services.registerInstance(IChatService, chat);
		services.registerInstance(ISessionsManagementService, sessions);
		using widget = kind === 'Code' ? services.createInstance(ChatWidgetModel, { selection }) : createSessionAshChatModel(services, chat, selection, sessions);
		await widget.initialize();
		assert.deepEqual(scopes, ['session-1']);
		changed.fire();
		changed.fire();
		await pending[1]!.complete(catalog('latest'));
		await waitFor(() => widget.inputState.skillSelectors[0]?.name === 'latest');
		await pending[0]!.complete(catalog('stale'));
		await nextTask();
		assert.equal(widget.inputState.skillSelectors[0]?.name, 'latest');
		assert.deepEqual(scopes, ['session-1', 'session-1', 'session-1']);
		changed.fire();
		widget.dispose();
		await pending[2]!.complete(catalog('disposed'));
		await nextTask();
		assert.equal(widget.inputState.skillSelectors[0]?.name, 'latest');
	});
}

test('instruction references reach Turn start, queue and steering without becoming document text', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	const contexts = [{ name: 'Review', content: '/workspace/.ash/instructions/review.md', kind: 'instruction' as const }];
	const options = { sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'Review this API', contexts };
	await chat.startTurn(options);
	await chat.queueTurn(options);
	await chat.steerTurn({ ...options, turnId: 'turn-1' });
	const input = [{ type: 'instruction', path: contexts[0]!.content }, { type: 'text', text: options.text }];
	assert.deepEqual(fake.turnStartRequests[0]?.input, input);
	assert.deepEqual(fake.queuedRequests[0]?.input, input);
	assert.deepEqual(fake.turnSteerRequests[0]?.input, input);
});

test('Language models service defaults discovered models to visible and persists manual changes', async () => {
	const enabled = [
		{ provider: 'openai', model: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' },
		{ provider: 'openai', model: 'gpt-6-astra', displayName: 'GPT-6 Astra' },
		{ provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
		{ provider: 'anthropic', model: 'claude-opus-5-5', displayName: 'claude-opus-5-5' },
		{ provider: 'anthropic', model: 'claude-sonnet-5-5', displayName: 'claude-sonnet-5-5' },
		{ provider: 'xai', model: 'grok-4.7', displayName: 'grok-4.7' },
	].map(({ provider, model, displayName }) => ({ model: { provider, model }, displayName }));
	const older = { model: { provider: 'openai', model: 'gpt-5.6' }, displayName: 'GPT-5.6' };
	const custom = { model: { provider: 'custom-gateway', model: 'private-model' }, displayName: 'Private model' };
	const catalog = [...enabled, older, custom];
	const fake = fakeApi({ models: catalog });
	using configuration = new WorkbenchConfigurationService();
	using storage = createTestStorage();
	using chat = createChatService(fake.api, configuration, storage);

	assert.deepEqual((await modelsFor(chat).listModels()).map(({ model, displayName }) => ({ model, displayName })), catalog);
	assert.equal(fake.modelListRequests.length, 1);
	await modelsFor(chat).setModelVisible(enabled[0]!.model, false);
	assert.deepEqual(await modelsFor(chat).listModels(), (await modelsFor(chat).listModelCatalog()).slice(1));
	using restored = createChatService(fake.api, configuration, storage);
	assert.deepEqual((await modelsFor(restored).listModels()).map(({ model, displayName }) => ({ model, displayName })), catalog.slice(1));
	await modelsFor(restored).setModelVisible(enabled[0]!.model, true);
	assert.deepEqual(configuration.getValue(ModelCatalogConfiguration.hiddenModels), []);
	assert.deepEqual((await modelsFor(chat).listModels()).map(({ model, displayName }) => ({ model, displayName })), catalog);
	await modelsFor(chat).refreshModels();
	assert.equal(fake.modelListRequests.length, 3);
	const definition = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(ModelCatalogConfiguration.hiddenModels)!;
	assert.deepEqual(definition.serialize(definition.parse([{ ...older.model, visible: true }, enabled[0]!.model])), [
		{ ...older.model, visible: true }, enabled[0]!.model,
	]);
	assert.throws(() => definition.parse([{ ...older.model, visible: 'true' }]), /must be a boolean/);
});

test('Chat and Code keep independent defaults and model choices for the same draft', async () => {
	const efforts = [{ effort: 'high' }] as const;
	const codeModel = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'Code model', supportedReasoningEfforts: efforts };
	const coworkModel = { model: { provider: 'anthropic', model: 'claude-opus-5-5' }, displayName: 'Cowork model', supportedReasoningEfforts: efforts };
	const fake = fakeApi({ models: [codeModel, coworkModel], createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }) });
	using configuration = new WorkbenchConfigurationService();
	using storage = createTestStorage();
	storage.store('cowork.currentLanguageModel', 'auto', StorageScope.PROFILE, StorageTarget.USER);
	await configuration.updateValue(NativeChatModelPreferences.defaultModelSetting, 'anthropic/claude-opus-5-5');
	using chat = createChatService(fake.api, configuration, storage);
	await modelsFor(chat).rememberSelectedModel(codeModel.model);
	using sessions = new SessionsManagementService(fake.api);
	const draft = sessions.createNewSession().composer!;
	using code = createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions);
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IAppServerSkillApi, skillServices.get(chat)!);
	using preferences = services.createInstance(NativeChatModelPreferencesService);
	assert.equal(storage.get(NativeChatModelPreferences.selectedModelStorageKey, StorageScope.PROFILE), 'auto');
	assert.equal(storage.get('cowork.currentLanguageModel', StorageScope.PROFILE), undefined);
	services.registerInstance(INativeChatModelPreferences, preferences);
	using cowork = createSessionAshChatModel(services, chat, { kind: 'untitled', session: draft }, sessions);
	await Promise.all([code.initialize(), cowork.initialize()]);
	assert.deepEqual([code.selectedModel, cowork.selectedModel], [codeModel.model, coworkModel.model]);
	await code.selectModel(codeModel.model);
	await cowork.selectAutomaticModel();
	assert.deepEqual([code.selectedModel, cowork.selectedModel], [codeModel.model, undefined]);
	await cowork.selectModel(codeModel.model);
	await cowork.selectReasoningEffort('high');
	await code.selectModel(coworkModel.model);
	assert.deepEqual([code.selectedModel, cowork.selectedModel], [coworkModel.model, codeModel.model]);
	await code.selectModel(codeModel.model);
	await cowork.selectModel(coworkModel.model);
	assert.deepEqual([code.selectedReasoningEffort, cowork.selectedReasoningEffort], [undefined, undefined]);
	await cowork.selectModel(codeModel.model);
	assert.deepEqual([code.selectedReasoningEffort, cowork.selectedReasoningEffort], [undefined, 'high']);
	await cowork.selectModel(coworkModel.model);
	const compactDraft = sessions.createNewSession('', { type: 'current' }, undefined, false, undefined, { mode: 'chat' }).composer!;
	using compact = createSessionAshChatModel(services, chat, { kind: 'untitled', session: compactDraft }, sessions, 'compact');
	await compact.initialize();
	await compact.selectModel(codeModel.model);
	assert.equal(compact.selectedReasoningEffort, 'high');
	await compact.selectModel(coworkModel.model);
	assert.equal(compact.selectedReasoningEffort, undefined);
	await configuration.updateValue(NativeChatModelPreferences.defaultModelSetting, '');
	assert.deepEqual([code.selectedModel, cowork.selectedModel], [codeModel.model, coworkModel.model]);
	using restoredCoworkPreferences = services.createInstance(NativeChatModelPreferencesService);
	const catalog = await modelsFor(chat).listModels();
	assert.deepEqual([modelsFor(chat).getDefaultNewChatModel(catalog), restoredCoworkPreferences.getDefaultNewChatModel(catalog)], [codeModel.model, coworkModel.model]);
	assert.deepEqual(sessions.untitledSessions.find(session => session.untitledSessionId === draft.untitledSessionId)?.model, codeModel.model);
	await cowork.send('Use the Cowork model');
	assert.deepEqual(fake.turnStartRequests.at(-1)?.model, coworkModel.model);
	assert.ok(fake.skillListRequests.includes(undefined));
	assert.equal(fake.skillListRequests.at(-1), 'created');
});

test('Chat migrates the former default model setting and respects an explicit new value', async () => {
	const onError = (error: unknown) => { throw error; };
	const key = NativeChatModelPreferences.defaultModelSetting;
	const migrated = await migrateSettings('{\n\t// Keep this comment\n\t"editor.fontSize": 14,\n\t"cowork.defaultmodel": " auto ",\n}', onError);
	assert.match(migrated, /\/\/ Keep this comment/u);
	assert.match(migrated, /"editor\.fontSize": 14/u);
	assert.match(migrated, /"sessions\.chat\.defaultModel": "auto"/u);
	assert.doesNotMatch(migrated, /cowork\.defaultmodel/u);
	assert.equal(await migrateSettings(migrated, onError), migrated);
	assert.deepEqual(JSON.parse(await migrateSettings(JSON.stringify({ 'cowork.defaultmodel': 'auto', [key]: 'provider/model' }), onError)), { [key]: 'provider/model' });
});

test('Chat default model settings use the Chinese catalog and reject invalid values', () => {
	initializeTestLocalization('zh-CN');
	try {
		const setting = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(NativeChatModelPreferences.defaultModelSetting)!;
		const schema = setting.setting;
		assert.ok(schema?.valueType === 'text');
		assert.deepEqual([schema.title, schema.description, schema.placeholder], ['默认聊天模型', '新 Ash 聊天使用的模型。填写 auto 或 provider/model 标识。', 'auto 或 provider/model']);
		assert.throws(() => setting.parse(42), /默认聊天模型必须是字符串/);
		assert.equal(setting.parse(' auto '), 'auto');
	} finally { resetNlsResolver(); }
});

test('New chats restore the last picker model across services and remember Auto', async () => {
	const first = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First' };
	const second = { model: { provider: 'anthropic', model: 'claude-opus-5-5' }, displayName: 'Second' };
	const fake = fakeApi({
		models: [first, second],
		createSession: session('created', 'created-thread'),
		thread: () => ({ ...thread(), threadId: 'created-thread' }),
	});
	using configuration = new WorkbenchConfigurationService();
	using storage = createTestStorage();
	using chat = createChatService(fake.api, configuration, storage);
	using sessions = new SessionsManagementService(fake.api);
	using picker = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await picker.initialize();
	await picker.selectModel(first.model);
	using remembered = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await remembered.initialize();
	assert.deepEqual(remembered.selectedModel, first.model);
	await remembered.send('Use the last picker model');
	assert.deepEqual(fake.turnStartRequests.at(-1)?.model, first.model);
	assert.ok(fake.skillListRequests.includes(undefined));
	assert.equal(fake.skillListRequests.at(-1), 'created');

	await picker.selectModel(second.model);
	using restoredChatService = createChatService(fake.api, configuration, storage);
	using restored = createWidgetModel(restoredChatService, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await restored.initialize();
	assert.deepEqual(restored.selectedModel, second.model);
	await restored.send('Use the latest picker model after restoring');
	assert.deepEqual(fake.turnStartRequests.at(-1)?.model, second.model);
	await picker.selectAutomaticModel();
	using automatic = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await automatic.initialize();
	assert.equal(automatic.isAutomaticModel, true);
	using restoredAutomaticService = createChatService(fake.api, configuration, storage);
	using restoredAutomatic = createWidgetModel(restoredAutomaticService, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await restoredAutomatic.initialize();
	assert.equal(restoredAutomatic.isAutomaticModel, true);
});

test('Existing chats keep their choice while new chats follow the last picker selection', async () => {
	const first = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First' };
	const second = { model: { provider: 'anthropic', model: 'claude-opus-5-5' }, displayName: 'Second' };
	const fake = fakeApi({ models: [first, second] });
	using configuration = new WorkbenchConfigurationService();
	using storage = createTestStorage();
	using chat = createChatService(fake.api, configuration, storage);
	using sessions = new SessionsManagementService(fake.api);
	using firstChat = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await firstChat.initialize();
	await firstChat.selectModel(first.model);
	using secondChat = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await secondChat.initialize();
	assert.deepEqual(secondChat.selectedModel, first.model);
	await secondChat.selectModel(second.model);
	assert.deepEqual(firstChat.selectedModel, first.model);
	using thirdChat = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await thirdChat.initialize();
	assert.deepEqual(thirdChat.selectedModel, second.model);
	await secondChat.selectAutomaticModel();
	assert.equal(secondChat.isAutomaticModel, true);
	assert.deepEqual(firstChat.selectedModel, first.model);
	using fourthChat = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await fourthChat.initialize();
	assert.equal(fourthChat.isAutomaticModel, true);
});

test('New Code conversations resolve workspace and profile pairs before the last choice', async () => {
	const efforts = [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] as const;
	const sol = { provider: 'openai', model: 'gpt-6.1-sol' };
	const luna = { provider: 'openai', model: 'gpt-6-luna' };
	const target = { type: 'local', root: '/workspace/first' } as const;
	const secondTarget = { type: 'local', root: '/workspace/second' } as const;
	const workspace = codeConversationWorkspaceKey(target)!;
	const defaults = { profile: { model: sol, effort: 'medium' }, workspaces: { [workspace]: { model: luna, effort: 'high' } } };
	const fake = fakeApi({ models: [sol, luna].map(model => ({ model, displayName: model.model, supportedReasoningEfforts: efforts })) });
	using configuration = new WorkbenchConfigurationService();
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	await configuration.updateValue(codeConversationDefaultsSetting, defaults);
	const start = (folder: typeof target | typeof secondTarget) => createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession(undefined, folder).composer! }, sessions);
	const pair = (model: ChatWidgetModel) => [model.selectedModel, model.selectedReasoningEffort];

	using existing = start(target);
	await existing.initialize();
	assert.deepEqual(pair(existing), [luna, 'high']);
	const draftId = sessions.activeUntitledSession!.untitledSessionId;
	await existing.selectModel(sol);
	await existing.selectReasoningEffort('low');
	assert.deepEqual(configuration.getValue(codeConversationDefaultsSetting), defaults);
	assert.equal((await fake.api.model.readDefaults()).revision, 1);

	using sameWorkspace = start(target);
	using otherWorkspace = start(secondTarget);
	await Promise.all([sameWorkspace.initialize(), otherWorkspace.initialize()]);
	assert.deepEqual(pair(sameWorkspace), [luna, 'high']);
	assert.deepEqual(pair(otherWorkspace), [sol, 'medium']);
	await configuration.updateValue(codeConversationDefaultsSetting, { workspaces: {} });
	await modelsFor(chat).refreshModels();
	assert.deepEqual(pair(sameWorkspace), [luna, 'high']);
	assert.deepEqual(pair(existing), [sol, 'low']);

	const savedDraft = sessions.untitledSessions.find(draft => draft.untitledSessionId === draftId)!;
	using restored = createWidgetModel(chat, { kind: 'untitled', session: savedDraft }, sessions);
	await restored.initialize();
	assert.deepEqual(pair(restored), [sol, 'low']);

	using inherited = start(target);
	await inherited.initialize();
	assert.deepEqual(pair(inherited), [sol, 'low']);
});

test('Code drafts drop the previous model effort when the workspace selects another model', async () => {
	const first = { provider: 'openai', model: 'gpt-6-luna' };
	const second = { provider: 'openai', model: 'gpt-6.1-sol' };
	const folder = { type: 'local', root: '/workspace/first' } as const;
	const fake = fakeApi({
		models: [first, second].map(model => ({ model, displayName: model.model, supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'medium' }] })),
		createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }),
	});
	using configuration = new WorkbenchConfigurationService();
	await configuration.updateValue(codeConversationDefaultsSetting, {
		profile: { model: second, effort: 'medium' }, workspaces: { [codeConversationWorkspaceKey(folder)!]: { model: first } },
	});
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	const draft = sessions.createNewSession(undefined, folder).composer!;
	using widget = createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions);
	await widget.initialize();
	assert.deepEqual(widget.selectedModel, first);
	await widget.selectReasoningEffort('low');
	sessions.setUntitledSessionWorkspace(draft.untitledSessionId, { type: 'local', root: '/workspace/second' });
	widget.selectUntitledSession(sessions.activeUntitledSession!);
	await widget.send('Continue in the second workspace');
	assert.deepEqual(fake.turnStartRequests[0]?.model, second);
	assert.equal(fake.turnStartRequests[0]?.reasoningEffort, 'medium');
});

test('Code drafts keep manual choices within a host and restore defaults when the host changes', async () => {
	const model = { provider: 'openai', model: 'gpt-6.1-sol' };
	const fake = fakeApi({ models: [{ model, displayName: 'Sol', supportedReasoningEfforts: [{ effort: 'medium' }] }] });
	using configuration = new WorkbenchConfigurationService();
	await configuration.updateValue(codeConversationDefaultsSetting, { profile: { model, effort: 'medium' }, workspaces: {} });
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	const draft = sessions.createNewSession().composer!;
	using widget = createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions);
	await widget.initialize();
	await widget.selectAutomaticModel();
	await widget.selectModel(model);
	const folder = { type: 'local', root: '/workspace/project' } as const;
	sessions.setUntitledSessionWorkspace(draft.untitledSessionId, folder);
	widget.selectUntitledSession(sessions.activeUntitledSession!);
	assert.equal(widget.selectedReasoningEffort, undefined);
	sessions.setUntitledSessionWorkspace(draft.untitledSessionId, folder, { providerId: 'ssh:other' });
	widget.selectUntitledSession(sessions.activeUntitledSession!);
	await waitFor(() => widget.selectedModel?.model === model.model);
	assert.equal(widget.selectedReasoningEffort, 'medium');
});

test('New Code defaults save staged model and effort changes for the captured workspace', async () => {
	const { CodeConversationDefaultsSettings } = await import('../../contrib/preferences/browser/sessionsPreferences.js');
	const sol = { provider: 'openai', model: 'gpt-6.1-sol' };
	const luna = { provider: 'openai', model: 'gpt-6-luna' };
	const fake = fakeApi({
		models: [
			{ model: sol, displayName: 'Sol', supportedReasoningEfforts: [{ effort: 'medium' }, { effort: 'high' }], defaultReasoningEffort: 'medium' },
			{ model: luna, displayName: 'Luna', supportedReasoningEfforts: [{ effort: 'low' }] },
		]
	});
	using configuration = new WorkbenchConfigurationService();
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerInstance(ISessionsManagementService, sessions);
	const workspace = { type: 'local', root: '/workspace/first' } as const;
	const otherWorkspace = { type: 'local', root: '/workspace/second' } as const;
	const workspaceKey = codeConversationWorkspaceKey(workspace)!;
	const otherKey = codeConversationWorkspaceKey(otherWorkspace)!;
	sessions.createNewSession(undefined, workspace);
	using settings = services.createInstance(CodeConversationDefaultsSettings);
	const select = (id: string) => {
		const field = settings.fields.find(field => field.id === id);
		assert.ok(field?.kind === 'select' || field?.kind === 'menu');
		assert.equal(field.kind, id.endsWith('-model') ? 'menu' : 'select');
		return { ...field, options: field.options.flatMap(option => 'value' in option ? [option] : []) };
	};
	const read = () => configuration.getValue<CodeConversationDefaults>(codeConversationDefaultsSetting);
	settings.setVisible(true);
	await waitFor(() => select('profile-model').enabled);
	initializeTestLocalization('zh-CN');
	try {
		const solOption = select('profile-model').options.find(option => option.label === 'Sol');
		assert.ok(solOption);
		select('profile-model').setValue(solOption.value);
		assert.ok(select('profile-effort').enabled);
		assert.equal(read().profile, undefined);
		assert.equal(select('profile-effort').options.find(option => option.value === '')?.label, '使用默认推理强度');
		select('profile-effort').setValue('high');
		assert.equal(select('profile-effort').value, 'high');
		select('profile-effort').setValue('');
		assert.equal(select('profile-effort').value, '');
		const lunaOption = select('profile-model').options.find(option => option.label === 'Luna');
		assert.ok(lunaOption);
		select('profile-model').setValue(lunaOption.value);
		select('workspace-model').setValue(solOption.value);
		select('workspace-effort').setValue('high');
		sessions.createNewSession(undefined, otherWorkspace);
		assert.ok(settings.description.includes(workspace.root));
		assert.deepEqual(read(), { workspaces: {} });
		await configuration.updateValue(codeConversationDefaultsSetting, { workspaces: { [otherKey]: { model: luna, effort: 'low' } } });
		assert.equal(await settings.save(), true);
		assert.deepEqual(read(), {
			profile: { model: luna },
			workspaces: { [workspaceKey]: { model: sol, effort: 'high' }, [otherKey]: { model: luna, effort: 'low' } },
		});
		assert.equal(settings.hasChanges, false);
		select('workspace-model').setValue('');
		assert.equal(read().workspaces[workspaceKey]?.effort, 'high');
	} finally { resetNlsResolver(); }
});

test('Model discovery refreshes the picker after an older catalog request completes', async () => {
	const discovered = createTestModel({
		model: { provider: 'custom-gateway', model: 'private-model' }, display_name: 'Private model', discovered: true,
		description: 'Private model overview',
		context_window: null, usable_context_window: null, default_context_window: null, maximum_context_window: null, long_context: null, selected_acceleration: null, acceleration_options: [],
		auto_compact_token_limit: null, capabilities: { tools: 'supported', reasoning: 'unknown', parallel_tool_calls: 'unknown', personality: 'unknown', image_detail_original: 'unknown', fast_mode: 'unknown' },
		supported_reasoning_efforts: [{ effort: 'low', description: 'Quick tasks' }], default_reasoning_effort: null, default_personality: null,
	});
	discovered.capabilities.fast_mode = 'supported';
	discovered.settings.service_tiers = [{ id: 'priority', name: 'Priority lane', description: 'Faster processing' }];
	discovered.settings.acceleration = { type: 'service_tier', service_tier: 'priority' };
	discovered.acceleration_options = [{ id: 'priority', name: 'Priority lane', description: 'Faster processing' }];
	const initial = new DeferredPromise<Awaited<ReturnType<IWorkbenchHost['model']['listModels']>>>();
	const fake = fakeApi();
	let loads = 0;
	using chat = createChatService({
		...fake.api, model: {
			...fake.api.model,
			listModels: async () => ++loads === 1 ? initial.p : agentModelCatalog([discovered]),
			listProviderModels: async () => (await agentModelCatalog([discovered])).models,
		}
	});
	const models = modelsFor(chat);
	const oldCatalog = models.listModelCatalog();
	const discovery = models.discoverProviderModels('custom-gateway');
	await initial.complete({ models: [] });
	assert.deepEqual(await oldCatalog, []);
	const pickerEntry = {
		model: discovered.model, displayName: discovered.display_name, description: discovered.description, discovered: true,
		capabilities: { toolCalling: 'supported', agentMode: 'unknown' }, source: { providerId: 'custom-gateway', connectionId: 'custom-gateway', metadata: 'providerLive' }, pricing: [],
		inputModalities: null, retirement: undefined,
		contextWindow: null, usableContextWindow: null, defaultContextWindow: null, maximumContextWindow: null, longContext: null,
		selectedAcceleration: null, accelerationOptions: [{ id: 'priority', name: 'Priority lane', description: 'Faster processing' }],
		supportedReasoningEfforts: [{ effort: 'low', description: 'Quick tasks' }],
	} satisfies ModelCatalogEntry;
	assert.deepEqual(await discovery, [pickerEntry]);
	assert.deepEqual(await models.listModelCatalog(), [pickerEntry]);
	assert.deepEqual(await models.listModels(), [pickerEntry]);
	await models.setModelVisible(discovered.model, false);
	assert.deepEqual(await models.listModels(), []);
	await models.setModelVisible(discovered.model, true);
	assert.deepEqual(await models.listModels(), [pickerEntry]);
	assert.equal(loads, 2);
	let changes = 0;
	using subscription = models.onDidChangeModels(() => changes++);
	discovered.settings.service_tiers[0].description = 'Updated processing terms';
	discovered.acceleration_options[0].description = 'Updated processing terms';
	const refreshed = await models.refreshModels();
	assert.deepEqual(refreshed[0].accelerationOptions, [{ id: 'priority', name: 'Priority lane', description: 'Updated processing terms' }]);
	assert.equal(changes, 1);
	assert.equal(pickerEntry.accelerationOptions[0].description, 'Faster processing');
	discovered.description = 'Updated overview';
	discovered.supported_reasoning_efforts[0].description = 'Updated explanation';
	const explained = await models.refreshModels();
	assert.equal(explained[0].description, 'Updated overview');
	assert.deepEqual(explained[0].supportedReasoningEfforts, [{ effort: 'low', description: 'Updated explanation' }]);
	assert.equal(changes, 2);
	assert.equal(pickerEntry.description, 'Private model overview');
	assert.equal(pickerEntry.supportedReasoningEfforts[0].description, 'Quick tasks');
});

test('Code keeps the selected model and its effort when the picker hides it', async () => {
	const entry = {
		model: { provider: 'openai', model: 'gpt-5.6-sol' },
		displayName: 'GPT-5.6 Sol',
		supportedReasoningEfforts: [{ effort: 'high' }],
	} as const;
	const activeSession = copySession(session('session-1', 'thread-1'), { model: entry.model });
	const fake = fakeApi({
		sessions: [activeSession], models: [entry],
		readModelAvailability: async () => ({ selected: 'ready', configuredDefault: null, defaultAvailability: 'unknown' }),
	});
	using configuration = new WorkbenchConfigurationService();
	await configuration.updateValue(ModelCatalogConfiguration.hiddenModels, [entry.model]);
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);

	await model.initialize();

	assert.deepEqual(await modelsFor(chat).listModels(), []);
	assert.deepEqual(model.models, []);
	assert.deepEqual(model.selectedModel, entry.model);
	assert.equal(model.inputState.selectedModelEntry?.displayName, entry.displayName);
	assert.equal(model.inputState.inputBlocked, false);
	await model.selectReasoningEffort('high');
	assert.equal(model.selectedReasoningEffort, 'high');

	using draft = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await draft.initialize();
	assert.deepEqual(draft.models, []);
	assert.deepEqual(draft.selectedModel, entry.model);
	assert.equal(draft.selectedReasoningEffort, 'high');
});

test('Code sends the selected model while its background availability check is pending', async () => {
	const selected = { provider: 'openai', model: 'gpt-6.1-sol' };
	const activeSession = copySession(session('session-1', 'thread-1'), { model: selected });
	const availability = new DeferredPromise<Awaited<ReturnType<IWorkbenchHost['model']['readModelAvailability']>>>();
	let checks = 0;
	const fake = fakeApi({
		sessions: [activeSession],
		models: [{ model: selected, displayName: 'Selected' }],
		readModelAvailability: () => { checks++; return availability.p; },
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	const send = model.send('Send while the check is pending');
	try {
		await waitFor(() => fake.turnStartRequests.length === 1);
		assert.ok(checks > 0, 'the background check is in flight');
		assert.deepEqual(fake.turnStartRequests[0].model, selected);
	} finally {
		await availability.complete({ selected: 'ready', configuredDefault: null, defaultAvailability: 'unknown' });
		await send;
	}
	const warmChecks = checks;
	await model.send('Send again with the same model');
	assert.equal(fake.turnStartRequests.length, 2);
	assert.equal(checks, warmChecks, 'sending does not refresh a warm model');
});

test('an unusable model budget blocks sending until a settings change restores availability', async () => {
	const selected = { provider: 'kimi-desktop', model: 'k2d8-preview' };
	const activeSession = copySession(session('session-1', 'thread-1'), { model: selected });
	let ready = false;
	const fake = fakeApi({
		sessions: [activeSession],
		models: [{ model: selected, displayName: 'K2.8 Preview' }],
		readModelAvailability: async () => ({ selected: ready ? 'ready' : 'contextUnavailable', configuredDefault: null, defaultAvailability: 'unknown' }),
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await waitFor(() => model.inputState.inputBlocked === true);
	assert.equal(model.inputState.status, 'K2.8 Preview has no usable context window. Check model settings or choose another model.');
	await assert.rejects(model.send('Keep the draft'), /no usable context window/);
	assert.equal(fake.turnStartRequests.length, 0);
	ready = true;
	fake.emit({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await waitFor(() => !model.inputState.inputBlocked);
	await model.send('Keep the draft');
	assert.deepEqual(fake.turnStartRequests[0].model, selected);
});

test('Code falls back for inherited drafts and waits for a replacement in existing conversations', async () => {
	const selected = { provider: 'openai', model: 'gpt-6.1-sol' };
	const fallback = { provider: 'openai', model: 'gpt-6-luna' };
	const activeSession = copySession(session('session-1', 'thread-1'), { model: selected });
	let status: Awaited<ReturnType<IWorkbenchHost['model']['readModelAvailability']>>['selected'] = 'unknown';
	const fake = fakeApi({
		sessions: [activeSession],
		models: [{ model: selected, displayName: 'Original' }, { model: fallback, displayName: 'Fallback' }],
		readModelAvailability: async model => ({
			selected: model?.model === selected.model ? status : 'ready',
			configuredDefault: fallback,
			defaultAvailability: 'ready',
		}),
	});
	using configuration = new WorkbenchConfigurationService();
	await configuration.updateValue(codeConversationDefaultsSetting, { profile: { model: selected, effort: 'high' }, workspaces: {} });
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	using existing = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await existing.initialize();
	await existing.selectModel(selected);
	assert.equal(existing.inputState.inputBlocked, false);

	status = 'retired';
	fake.emit({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await waitFor(() => existing.inputState.inputBlocked === true);
	assert.deepEqual(existing.selectedModel, selected);
	const retiredMessage = 'Original has been retired. Choose another model to send.';
	assert.equal(existing.inputState.status, retiredMessage);
	await assert.rejects(existing.send('Keep the draft'), { message: retiredMessage });
	assert.equal(fake.turnStartRequests.length, 0);

	using draft = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await draft.initialize();
	await waitFor(() => draft.selectedModel?.model === fallback.model);
	assert.deepEqual(draft.selectedModel, fallback);
	assert.equal(draft.selectedReasoningEffort, undefined);
	assert.deepEqual(configuration.getValue<CodeConversationDefaults>(codeConversationDefaultsSetting).profile?.model, selected);
	assert.deepEqual(existing.selectedModel, selected);

	await existing.selectModel(fallback);
	await existing.send('Send the retained draft');
	assert.deepEqual(fake.turnStartRequests.at(-1)?.model, fallback);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} reopens root and child models independently of the profile default`, async () => {
		const rootModel = { provider: 'provider', model: 'root-a' };
		const childModel = { provider: 'provider', model: 'child-b' };
		const defaultModel = { provider: 'provider', model: 'default-c' };
		const durable = copySession(session('session-1', 'thread-1'), {
			model: rootModel,
			chats: [...session('session-1', 'thread-1').chats.get(), { threadId: 'child', origin: { type: 'fork' as const, parentThreadId: 'thread-1', parentSequence: 4 }, status: 'active' as const }],
		});
		const root = thread('Root answer');
		let currentThread = { ...root, turns: root.turns.map(turn => ({ ...turn, model: rootModel })) };
		const fake = fakeApi({ sessions: [durable], models: [rootModel, childModel, defaultModel].map(model => ({ model, displayName: model.model })), thread: () => currentThread });
		await fake.api.model.configureDefaults({ model: defaultModel }, (await fake.api.model.readDefaults()).revision);
		using configuration = new WorkbenchConfigurationService();
		await configuration.updateValue(NativeChatModelPreferences.defaultModelSetting, 'provider/default-c');
		using chat = createChatService(fake.api, configuration);
		using sessions = new SessionsManagementService(fake.api);
		await sessions.openThread('session-1', 'thread-1');
		using services = new InstantiationService();
		using commands = new CommandService(services);
		services.registerInstance(ICommandService, commands);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		services.registerInstance(IAppServerSkillApi, fake.api.skills);
		services.registerInstance(ILanguageModelsService, modelsFor(chat));
		services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
		services.registerInstance(IConfigurationService, configuration);
		using storage = createTestStorage();
		services.registerInstance(IStorageService, storage);
		using preferences = services.createInstance(NativeChatModelPreferencesService);
		services.registerInstance(INativeChatModelPreferences, preferences);
		const selection = { kind: 'session' as const, active: sessions.active! };
		services.registerInstance(IContextKeyService, inputResources.add(new ContextKeyService()));
		services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
		services.registerInstance(IChatService, chat);
		services.registerInstance(ISessionsManagementService, sessions);
		using widget = kind === 'Code' ? services.createInstance(ChatWidgetModel, { selection }) : createSessionAshChatModel(services, chat, selection, sessions);
		await widget.initialize();
		assert.deepEqual({ catalog: sessions.active?.session.model.get(), picker: widget.inputState.selectedModel }, { catalog: rootModel, picker: rootModel });
		await widget.send('Continue the root');
		currentThread = { ...root, threadId: 'child', origin: { type: 'fork', parentThreadId: 'thread-1', parentSequence: 4 }, turns: root.turns.map(turn => ({ ...turn, model: childModel })) };
		await sessions.openThread('session-1', 'child');
		await widget.selectThread(sessions.active!);
		assert.deepEqual({ catalog: sessions.active?.session.model.get(), picker: widget.inputState.selectedModel }, { catalog: rootModel, picker: childModel });
		await widget.send('Continue the child');
		assert.deepEqual(fake.turnStartRequests.map(request => request.model), [rootModel, childModel]);
	});

	test(`${kind} preserves an unsent manual choice and explicit Auto across Session catalog model updates`, async () => {
		const initialModel = { provider: 'provider', model: 'initial' };
		const nextModel = { provider: 'provider', model: 'next' };
		const manualModel = { provider: 'provider', model: 'manual' };
		const persisted = [copySession(session('session-1', 'thread-1'), { model: initialModel })];
		const fake = fakeApi({ sessions: persisted, models: [initialModel, nextModel, manualModel].map(model => ({ model, displayName: model.model })) });
		using chat = createChatService(fake.api);
		await modelsFor(chat).setModelVisible(manualModel, true);
		using sessions = new SessionsManagementService(fake.api);
		await sessions.openThread('session-1', 'thread-1');
		using services = new InstantiationService();
		using commands = new CommandService(services);
		services.registerInstance(ICommandService, commands);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		services.registerInstance(IAppServerSkillApi, fake.api.skills);
		services.registerInstance(ILanguageModelsService, modelsFor(chat));
		services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
		using configuration = new WorkbenchConfigurationService();
		using storage = createTestStorage();
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IStorageService, storage);
		using preferences = services.createInstance(NativeChatModelPreferencesService);
		services.registerInstance(INativeChatModelPreferences, preferences);
		const selection = { kind: 'session' as const, active: sessions.active! };
		services.registerInstance(IContextKeyService, inputResources.add(new ContextKeyService()));
		services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
		services.registerInstance(IChatService, chat);
		services.registerInstance(ISessionsManagementService, sessions);
		using widget = kind === 'Code' ? services.createInstance(ChatWidgetModel, { selection }) : createSessionAshChatModel(services, chat, selection, sessions);
		await widget.initialize();
		await widget.selectModel(manualModel);
		persisted[0] = copySession(persisted[0]!, { model: nextModel });
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
		await waitFor(() => sessions.active?.session.model.get()?.model === nextModel.model);
		await widget.selectThread(sessions.active!);
		assert.deepEqual({ selected: widget.inputState.selectedModel, automatic: widget.inputState.isAutomaticModel }, { selected: manualModel, automatic: false });
		await widget.send('Use the unsent manual choice');
		await widget.selectAutomaticModel();
		persisted[0] = copySession(persisted[0]!, { model: initialModel });
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
		await waitFor(() => sessions.active?.session.model.get()?.model === initialModel.model);
		await widget.selectThread(sessions.active!);
		assert.equal(widget.inputState.isAutomaticModel, true);
		await widget.send('Use explicit Auto');
		assert.deepEqual(fake.turnStartRequests.map(request => request.model), [manualModel, undefined]);
	});
}

test('ChatWidgetModel keeps per-chat choices and records the last selection without writing backend defaults', async () => {
	const firstModel: ModelRef = { provider: 'openai', model: 'gpt-first' };
	const secondModel: ModelRef = { provider: 'openai', model: 'gpt-second' };
	const activeSession = copySession(session('session-1', 'thread-1'), {
		chats: [
			{ threadId: 'thread-1', origin: { type: 'root' as const }, status: 'active' as const },
			{ threadId: 'thread-2', origin: { type: 'root' as const }, status: 'active' as const },
		],
	});
	let currentThread = thread();
	const fake = fakeApi({ sessions: [activeSession], models: [firstModel, secondModel].map(model => ({ model, displayName: model.model })), thread: () => currentThread });
	using chat = createChatService(fake.api);
	await modelsFor(chat).setModelVisible(firstModel, true);
	await modelsFor(chat).setModelVisible(secondModel, true);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.selectModel(firstModel);
	await model.send('first chat');
	currentThread = { ...thread(), threadId: 'thread-2' };
	await model.selectThread({ session: activeSession, threadId: 'thread-2' });
	await model.selectModel(secondModel);
	await model.send('second chat');
	currentThread = thread();
	await model.selectThread({ session: activeSession, threadId: 'thread-1' });

	assert.deepEqual(fake.turnStartRequests.map(request => request.model), [firstModel, secondModel]);
	assert.deepEqual(model.selectedModel, firstModel);
	assert.equal((await fake.api.model.readDefaults()).model, null);
	using draft = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await draft.initialize();
	assert.deepEqual(draft.selectedModel, secondModel);
});

test('Model efforts survive reopening, clear independently and follow the current connection capabilities', async () => {
	const first = { provider: 'openai', model: 'gpt-6.1-sol' };
	const second = { provider: 'custom', model: first.model };
	const efforts = [{ effort: 'high' }, { effort: 'low' }] as const;
	using storage = createTestStorage();
	const open = async (levels: readonly { effort: 'low' | 'high'; }[]) => {
		const fake = fakeApi({
			models: [
				{ model: first, displayName: 'First', supportedReasoningEfforts: levels },
				{ model: second, displayName: 'Second', supportedReasoningEfforts: efforts },
			]
		});
		const chat = inputResources.add(createChatService(fake.api, undefined, storage));
		await modelsFor(chat).setModelVisible(second, true);
		const sessions = inputResources.add(new SessionsManagementService(fake.api));
		const model = inputResources.add(createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions));
		await model.initialize();
		return { model, refresh: () => modelsFor(chat).refreshModels() };
	};
	// A pre-migration profile stores the last pair together, even when both models support it.
	storage.store('sessions.code.lastConversationModel.local-agent-host', JSON.stringify({ model: first, effort: 'high' }), StorageScope.PROFILE, StorageTarget.MACHINE);
	const { model: original } = await open(efforts);
	assert.deepEqual([original.selectedModel, original.selectedReasoningEffort], [first, 'high']);
	await original.selectModel(second);
	assert.equal(original.selectedReasoningEffort, undefined);
	await original.selectReasoningEffort('low');
	const available: { effort: 'low' | 'high'; }[] = [{ effort: 'low' }];
	const { model: limited, refresh } = await open(available);
	assert.deepEqual([limited.selectedModel, limited.selectedReasoningEffort], [second, 'low']);
	await limited.selectModel(first);
	assert.equal(limited.selectedReasoningEffort, undefined);
	available.push({ effort: 'high' });
	await refresh();
	await waitFor(() => limited.selectedReasoningEffort === 'high');
	const { model: restored } = await open(efforts);
	assert.equal(restored.selectedReasoningEffort, 'high');
	await restored.selectReasoningEffort(undefined);
	await restored.selectModel(second);
	assert.equal(restored.selectedReasoningEffort, 'low');
	await restored.selectModel(first);
	assert.equal(restored.selectedReasoningEffort, undefined);
});

test('Compact Chat restores the preferred effort when the connection supports it again', async () => {
	const { ChatWorkspaceContribution } = await import('../../contrib/chat/electron-browser/chatWorkspace.contribution.js');
	const first = { provider: 'openai', model: 'gpt-6.1-sol' };
	const second = { provider: 'openai', model: 'gpt-6-astra' };
	const levels: { effort: 'low' | 'high'; }[] = [{ effort: 'low' }, { effort: 'high' }];
	const active = { session: session('session-1', 'thread-1'), threadId: 'thread-1' };
	const fake = fakeApi({
		sessions: [active.session], models: [
			{ model: first, displayName: 'First', supportedReasoningEfforts: levels },
			{ model: second, displayName: 'Second' },
		]
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using contextView = new BrowserContextViewService(document.body);
	using services = createInputServices(contextView, chat).createChild();
	const reference = { kind: 'thread' as const, sessionId: active.session.sessionId, threadId: active.threadId };
	const selection = observableValue<StoredChatSelection>('selection', reference);
	const view = {
		chatSelection: selection, ...testSessionPanes({ reference: selection, compact: () => ({ kind: 'session', active }) }),
		setChatModelPreference: (preference: SessionsChatModelPreference) => selection.set({ ...reference, ...preference }),
	} as unknown as ISessionsService;
	services.registerInstance(ISessionsService, view);
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(IAgentConnection, fake.api);
	services.registerSingleton(ISessionPrimaryProviderServices, () => services.createInstance(SessionProviderServices));
	services.registerSingleton(INativeChatModelPreferences, () => services.createInstance(NativeChatModelPreferencesService));
	let source: IChatViewSource | undefined;
	using contribution = new ChatWorkspaceContribution(
		constObservable([]),
		{ _serviceBrand: undefined } as IAgentWindowService, services.get(IStorageService), view, sessions,
		{ registerOpener: () => Disposable.None } as unknown as IOpenerService,
		{ registerSource: (_id: string, value: IChatViewSource) => { source = value; return Disposable.None; } } as unknown as IChatViewFactory,
		{ _serviceBrand: undefined, records: constObservable([]), activity: constObservable(undefined), watch: () => { throw new Error('Unexpected watch'); }, write: async () => { throw new Error('Unexpected write'); } },
	);
	assert.ok(source);
	using widget = services.createInstance(source.model.ctor, ...source.model.staticArguments, view.compactPane);
	assert.ok(widget instanceof AshChatModel);
	await widget.initialize();
	await widget.selectModel(first);
	await widget.selectReasoningEffort('high');
	await widget.selectModel(second);
	levels.pop();
	await modelsFor(chat).refreshModels();
	await waitFor(() => widget.models.find(entry => entry.model.model === first.model)?.supportedReasoningEfforts?.length === 1);
	await widget.selectModel(first);
	assert.equal(widget.selectedReasoningEffort, undefined);
	assert.equal(selection.get().effort, 'high');
	levels.push({ effort: 'high' });
	await modelsFor(chat).refreshModels();
	await waitFor(() => widget.selectedReasoningEffort === 'high');
});

test('ChatWidgetModel restores independent efforts across compatible models and sends the selected level', async () => {
	const first = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First', supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high' }] as const };
	const second = { model: { provider: 'openai', model: 'gpt-6-astra' }, displayName: 'Second', supportedReasoningEfforts: [{ effort: 'medium' }, { effort: 'high' }] as const };
	const limited = { model: { provider: 'example', model: 'limited' }, displayName: 'Limited', supportedReasoningEfforts: [{ effort: 'medium' }] as const };
	const activeSession = session('session-1', 'thread-1');
	const previous = thread('previous answer');
	const fake = fakeApi({
		sessions: [activeSession], models: [first, second, limited],
		thread: () => ({ ...previous, turns: previous.turns.map(turn => ({ ...turn, model: first.model, reasoningEffort: 'high' as const })) }),
	});
	using chat = createChatService(fake.api);
	await modelsFor(chat).setModelVisible(limited.model, true);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	assert.equal(model.inputState.selectedReasoningEffort, 'high');
	await model.selectReasoningEffort(undefined);
	assert.equal(model.inputState.selectedReasoningEffort, undefined);
	await model.selectModel(first.model);
	await model.selectReasoningEffort('high');
	await model.selectModel(second.model);
	assert.equal(model.inputState.selectedReasoningEffort, undefined);
	await model.selectReasoningEffort('medium');
	await model.selectModel(first.model);
	assert.equal(model.inputState.selectedReasoningEffort, 'high');
	await model.selectModel(second.model);
	assert.equal(model.inputState.selectedReasoningEffort, 'medium');
	await model.send('Use medium effort');
	assert.deepEqual(fake.turnStartRequests[0]?.model, second.model);
	assert.equal(fake.turnStartRequests[0]?.reasoningEffort, 'medium');

	await model.selectModel(limited.model);
	assert.equal(model.inputState.selectedReasoningEffort, undefined);
	await assert.rejects(model.selectReasoningEffort('high'), /does not support/);
	assert.equal((await fake.api.model.readDefaults()).reasoningEffort, null);
	await model.selectModel(first.model);
	assert.equal(model.inputState.selectedReasoningEffort, 'high');
	using draft = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await draft.initialize();
	assert.equal(draft.selectedReasoningEffort, 'high');
	await model.selectAutomaticModel();
	assert.equal(model.inputState.selectedReasoningEffort, undefined);
	await assert.rejects(model.selectReasoningEffort('medium'), /Select a model/);
});

for (const phase of ['creating the Session', 'loading the Thread'] as const) test(`New Chat keeps its accepted model and effort while ${phase}`, async () => {
	const entry = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First', supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high' }] as const };
	const fake = fakeApi({
		models: [entry],
		createSession: session('session-1', undefined, 'New Chat'),
		createThread: { session: session('session-1', 'thread-1', 'New Chat'), threadId: 'thread-1' },
	});
	const preparing = new DeferredPromise<void>();
	const finishPreparation = new DeferredPromise<void>();
	const pause = async () => {
		await preparing.complete();
		await finishPreparation.p;
	};
	if (phase === 'creating the Session') {
		const create = fake.api.session.create;
		fake.api.session.create = async (...args) => {
			await pause();
			return create(...args);
		};
	} else {
		const subscribe = fake.api.thread.subscribe;
		fake.api.thread.subscribe = async (...args) => {
			await pause();
			return subscribe(...args);
		};
	}
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	const untitled = sessions.createNewSession().composer!;
	using model = createWidgetModel(chat, { kind: 'untitled', session: untitled }, sessions);
	await model.initialize();

	await model.selectModel(entry.model);
	model.selectUntitledSession(sessions.untitledSessions.find(session => session.untitledSessionId === untitled.untitledSessionId)!);
	await model.selectReasoningEffort('high');
	const sending = model.send('Use high effort');
	await Promise.race([preparing.p, sending]);
	assert.equal(preparing.isResolved, true);
	try {
		await model.selectAutomaticModel();
	} finally {
		await finishPreparation.complete();
		await sending;
	}

	assert.deepEqual(fake.turnStartRequests[0]?.model, entry.model);
	assert.equal(fake.turnStartRequests[0]?.modelRouting, undefined);
	assert.equal(fake.turnStartRequests[0]?.reasoningEffort, 'high');
	assert.equal(model.inputState.isAutomaticModel, true);
	assert.equal(model.inputState.selectedReasoningEffort, undefined);
});

test('ChatWidgetModel Auto retains the configured profile model and leaves Turn resolution to the backend', async () => {
	const sessionModel: ModelRef = { provider: 'openai', model: 'gpt-default' };
	const manualModel: ModelRef = { provider: 'openai', model: 'gpt-manual' };
	const activeSession = copySession(session('session-1', 'thread-1'), { model: sessionModel });
	const fake = fakeApi({ sessions: [activeSession], models: [sessionModel, manualModel].map(model => ({ model, displayName: model.model })) });
	await fake.api.model.configureDefaults({ model: sessionModel }, 1);
	using chat = createChatService(fake.api);
	await modelsFor(chat).setModelVisible(manualModel, true);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.selectModel(manualModel);
	assert.equal(model.inputState.isAutomaticModel, false);
	await model.selectAutomaticModel();
	assert.equal(model.inputState.isAutomaticModel, true);
	assert.deepEqual(model.selectedModel, sessionModel);
	await model.send('Use the session model');

	assert.equal(fake.turnStartRequests[0]?.model, undefined);
	assert.equal(fake.turnStartRequests[0]?.modelRouting, 'auto');
	assert.deepEqual((await fake.api.model.readDefaults()).model, sessionModel);
});

test('ChatWidgetModel sends image-only input using the selected approval mode', async () => {
	const fake = fakeApi({
		createSession: session('session-1', undefined, 'New Chat'),
		createThread: { session: session('session-1', 'thread-1', 'New Chat'), threadId: 'thread-1' },
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await model.initialize();
	model.selectApprovalMode('auto');
	await model.send('', undefined, [{ name: 'image.png', content: 'data:image/png;base64,aGVsbG8=', kind: 'image' }]);
	assert.equal(fake.turnStartRequests[0]?.approvalMode, 'auto');
	assert.deepEqual(fake.turnStartRequests[0]?.input, [{ type: 'image', url: 'data:image/png;base64,aGVsbG8=' }]);
	assert.equal(model.inputState.approvalMode, 'auto');
});

test('ChatWidgetModel steers an active Turn instead of starting another Turn', async () => {
	const activeSession = session('session-1', 'thread-1');
	const activeThread: Thread = {
		...thread(),
		sequence: 4,
		turns: [{
			turnId: 'turn-running',
			status: 'running',
			kind: 'coding',
			toolMode: 'direct',
			approvalMode: 'manual',
			usage: emptyUsage(),
			items: [{
				type: 'userMessage',
				itemId: 'item-user',
				turnId: 'turn-running',
				text: 'initial request',
			}],
		}],
	};
	const fake = fakeApi({ sessions: [activeSession], thread: () => activeThread });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.send('focus on the failing test');

	assert.equal(fake.turnStartRequests.length, 0);
	assert.deepEqual(fake.turnSteerRequests, [{
		commandId: fake.turnSteerRequests[0]?.commandId,
		sessionId: 'session-1',
		threadId: 'thread-1',
		turnId: 'turn-running',
		expectedSequence: 4,
		input: [{ type: 'text', text: 'focus on the failing test' }],
	}]);
});

test('ChatWidgetModel dispatches compact as a standalone server command', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], thread: () => thread('previous answer') });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.executeServerCommand('compact', 'preserve the deployment decision');

	assert.equal(fake.turnStartRequests.length, 0);
	assert.deepEqual(fake.turnCompactRequests, [{
		commandId: fake.turnCompactRequests[0]?.commandId,
		sessionId: 'session-1',
		threadId: 'thread-1',
		expectedSequence: 4,
		retentionPrompt: 'preserve the deployment decision',
	}]);
});

test('History and workflow commands keep an unsent Code draft', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	const untitled = sessions.createNewSession().composer!;
	using model = createWidgetModel(chat, { kind: 'untitled', session: untitled }, sessions);
	await model.initialize();

	await assert.rejects(model.executeServerCommand('compact', 'retain the decision'), /before compacting context/);
	await assert.rejects(model.executeServerCommand('recap', ''), /before using \/recap/);
	for (const [name, argument] of [
		['team', ''], ['team', 'status'], ['team', 'resume use the prior decision'], ['team', 'cancel'],
	]) {
		await assert.rejects(model.executeServerCommand(name, argument), /Open a session with an existing task/);
	}
	assert.equal(model.untitledSessionId, untitled.untitledSessionId);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.turnCompactRequests.length, 0);
	assert.equal(fake.turnStartRequests.length, 0);
});

test('Code workflow and task commands submit to the originating Thread', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], thread: () => thread('previous answer') });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	const commands = [
		['init', 'workspace'], ['team', 'Plan the migration'], ['team', 'status'],
		['ask', 'Explain the decision'], ['plan', 'Propose a fix'], ['debug', 'Investigate the failure'], ['swarm', 'Compare two files'],
	];
	for (const [name, argument] of commands) {
		await model.executeServerCommand(name, argument);
	}
	assert.equal(fake.createSessionRequests.length, 0);
	assert.deepEqual(fake.turnStartRequests.map(request => [request.sessionId, request.threadId, request.input]),
		commands.map(([name, argument]) => ['session-1', 'thread-1', [{ type: 'text', text: `/${name} ${argument}` }]]));
});

test('ChatWidgetModel queues a task command while keeping the active Turn unchanged', async () => {
	const activeSession = session('session-1', 'thread-1');
	const value = thread('working');
	value.turns[0]!.status = 'running';
	value.turns[0]!.instructions = taskInstructions('plan');
	const fake = fakeApi({ sessions: [activeSession], thread: () => value });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.selectAutomaticModel();
	model.selectApprovalMode('auto');
	await model.send('/swarm Implement independent steps', undefined, [{ name: 'image.png', content: 'data:image/png;base64,aGVsbG8=', kind: 'image' }]);
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(fake.turnSteerRequests.length, 0);
	assert.deepEqual(fake.queuedRequests, [{
		commandId: fake.queuedRequests[0]!.commandId,
		sessionId: 'session-1', threadId: 'thread-1',
		model: undefined, reasoningEffort: undefined,
		modelRouting: 'auto',
		commandInterpretation: undefined,
		toolMode: undefined,
		input: [{ type: 'image', url: 'data:image/png;base64,aGVsbG8=' }, { type: 'text', text: '/swarm Implement independent steps' }],
		approvalMode: 'auto',
	}]);
	assert.equal(model.thread?.turns[0]?.execution, 'plan');
	assert.equal(value.turns[0]!.approvalMode, 'manual');

});

for (const kind of ['tool', 'shell', 'contextCompaction', 'advisor'] as const) {
	test(`ChatWidgetModel queues user follow-ups after an active ${kind} Turn instead of losing them to steering`, async () => {
		const activeSession = session('session-1', 'thread-1');
		const value = thread('previous result');
		value.turns[0]!.status = 'running';
		value.turns[0]!.kind = kind;
		const fake = fakeApi({ sessions: [activeSession], thread: () => value });
		using chat = createChatService(fake.api);
		using sessions = new SessionsManagementService(fake.api);
		using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
		await model.initialize();
		await model.send('Follow up', undefined, [{ name: 'App context', content: 'latest context' }]);
		assert.equal(fake.turnStartRequests.length, 0);
		assert.equal(fake.turnSteerRequests.length, 0);
		assert.equal(fake.queuedRequests.length, 1);
		assert.deepEqual(fake.queuedRequests[0]?.input, [{ type: 'context', name: 'App context', content: 'latest context' }, { type: 'text', text: 'Follow up' }]);
	});
}

test('Chat accessibility help explains task commands in Chinese and restores input focus', async () => {
	initializeTestLocalization('zh-CN');
	try {
		using fixture = await sessionsInputFixture();
		fixture.input.focus();
		const focused = document.activeElement;
		const provider = focusedChatHelp(fixture.services);
		assert.match(provider.provideContent(), /\/ask.*\/plan.*\/debug.*\/swarm/u);
		assert.match(provider.provideContent(), /权限菜单提供 Auto、Manual 和 Bypass permissions/);
		assert.doesNotMatch(provider.provideContent(), /按 1、2、3/);
		assert.equal(provider.provideContent().match(/聊天：配置工具/g)?.length, 1);
		(focused as HTMLElement).blur();
		provider.dispose();
		assert.equal(document.activeElement, focused);
	} finally { resetNlsResolver(); }
});

for (const source of [undefined, 'automation'] as const) test(`Code permission choices for a ${source ?? 'user'} session`, async () => {
	const current = copySession(session('session-1', 'thread-1'), { source });
	const fake = fakeApi({ sessions: [current] });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: current, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	assert.equal(model.permissionModeState.available, source !== 'automation');
});

test('Code permission icon follows the mode and warns when Auto overrides a Manual default', async () => {
	using changed = new Emitter<void>();
	let defaultMode: 'auto' | 'manual' = 'auto';
	using fixture = await sessionsInputFixture(undefined, undefined, undefined, {
		_serviceBrand: undefined,
		onDidChange: changed.event,
		read: async () => ({ revision: 1, settings: { approvalMode: defaultMode, commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }),
		configure: async () => { },
	});
	const add = fixture.input.element.querySelector<HTMLButtonElement>('[data-action-id="ash.chat.input.attach"] button')!;
	const indicator = () => add.querySelector<HTMLElement>('.ash-chat-permission-indicator')!;
	assert.equal(indicator().dataset.ashIconId, 'sparkle');
	assert.equal(indicator().classList.contains('warning'), false);
	fixture.model.selectApprovalMode('manual');
	assert.equal(indicator().dataset.ashIconId, 'hand');
	assert.equal(add.getAttribute('aria-description'), 'Permissions: Manual');
	fixture.model.selectApprovalMode('bypassPermissions');
	assert.equal(indicator().dataset.ashIconId, 'unlimited');
	assert.equal(indicator().classList.contains('warning'), true);
	fixture.model.selectApprovalMode('auto');
	assert.equal(indicator().dataset.ashIconId, 'sparkle');
	assert.equal(indicator().classList.contains('warning'), false);
	defaultMode = 'manual';
	changed.fire();
	await nextTask();
	assert.equal(indicator().classList.contains('warning'), true);
	assert.equal(add.getAttribute('aria-description'), 'Permissions: Auto');
	assert.equal(add.querySelectorAll('.ash-chat-permission-indicator').length, 1);
});

for (const locale of ['en', 'zh-CN']) test(`Permission menu exposes option descriptions and restores focus after accessibility help (${locale})`, async () => {
	initializeTestLocalization(locale);
	try {
		using fixture = await sessionsInputFixture();
		using menus = fixture.services.createInstance(BrowserContextMenuService);
		fixture.services.registerInstance(IContextMenuService, menus);
		const add = fixture.input.element.querySelector<HTMLButtonElement>('[data-action-id="ash.chat.input.attach"] button')!;
		assert.ok(add);
		fixture.input.appendToDraft('Keep this draft');
		const registrations = AccessibleViewRegistry.getImplementations().length;
		fixture.input.openPermissionPicker();
		await nextTask();
		const menu = document.querySelector<HTMLElement>('.ash-chat-permission-menu')!;
		assert.ok(menu);
		const options = menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
		const [firstOption, secondOption] = options;
		assert.ok(firstOption && secondOption);
		const initialFocus = document.activeElement;
		assert.ok(initialFocus && menu.contains(initialFocus));
		initialFocus.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
		assert.equal(document.activeElement, firstOption);
		assert.equal(firstOption.getAttribute('aria-expanded'), null);
		firstOption.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
		assert.equal(document.activeElement, secondOption);
		for (const option of options) {
			const description = option.querySelector('.ash-icon-label-description')?.textContent;
			assert.ok(description);
			assert.equal(option.getAttribute('aria-description'), description);
			assert.equal(option.getAttribute('aria-expanded'), null);
		}
		const selected = document.activeElement;

		assert.ok(menu.isConnected);
		assert.equal(document.activeElement, selected);
		const provider = focusedChatHelp(fixture.services);
		assert.match(provider.provideContent(), locale === 'en' ? /^Permissions/ : /^权限/);
		assert.match(provider.provideContent(), locale === 'en' ? /Press Enter or Space to select it/ : /按 Enter 或空格确认选择/);
		assert.doesNotMatch(provider.provideContent(), /Chat: Configure Tools|工作区|workspace|1, 2, or 3|1、2、3/);
		provider.dispose();
		assert.equal(document.activeElement, selected);
		const closingProvider = focusedChatHelp(fixture.services);
		menus.hideContextMenu();
		closingProvider.dispose();
		const reopened = document.querySelector('.ash-chat-permission-submenu');
		assert.ok(reopened && reopened !== menu);
		assert.equal(document.activeElement, reopened.querySelector('[aria-checked="true"]'));
		menus.hideContextMenu();
		assert.equal(AccessibleViewRegistry.getImplementations().length, registrations);
		assert.equal((await fixture.input.captureDraft())?.draft.text, 'Keep this draft');
	} finally { resetNlsResolver(); }
});

for (const locale of ['en', 'zh-CN']) test(`Chat accessibility help follows Code and reply capabilities (${locale})`, async () => {
	initializeTestLocalization(locale);
	try {
		using fixture = await sessionsInputFixture();
		fixture.input.focus();
		const codeInput = document.activeElement;
		using codeHelp = focusedChatHelp(fixture.services);
		assert.equal(codeHelp.provideContent().match(locale === 'en' ? /Chat: Configure Tools/g : /聊天：配置工具/g)?.length, 1);
		assert.match(codeHelp.provideContent(), locale === 'en' ? /Artifacts above the input/u : /输入框上方的「产物」/u);
		codeHelp.dispose();
		assert.equal(document.activeElement, codeInput);
		using inputOwner = new DisposableStore();
		inputOwner.add(fixture.services.createInstance(SideChatSlashCommandContribution));
		inputOwner.add(fixture.services.createInstance(BtwSlashCommandContribution));
		using input = fixture.services.createInstance(ReplyChatInputFactory).createSessionInput(document.body, fixture.delegate, fixture.model, inputOwner);
		input.render(fixture.model.inputState);
		input.focus();
		const focused = document.activeElement;
		const provider = focusedChatHelp(fixture.services);
		assert.match(provider.provideContent(), locale === 'en' ? /Chat input/ : /聊天输入/);
		assert.match(provider.provideContent(), locale === 'en' ? /The model picker is on the right/u : /模型选择器位于卡片右侧/u);
		assert.doesNotMatch(provider.provideContent(), /New worktree asks|新建 worktree/);
		assert.doesNotMatch(provider.provideContent(), /Chat: Configure Tools|聊天：配置工具/);
		assert.match(provider.provideContent(), locale === 'en' ? /\/side followed by a question/ : /输入 \/side 和问题/u);
		assert.doesNotMatch(provider.provideContent(), /\/ask|\/plan|\/debug|\/swarm/u);
		provider.dispose();
		assert.equal(document.activeElement, focused);
	} finally { resetNlsResolver(); }
});

test('ChatWidgetModel keeps ordinary requests independent of restored task history', async () => {
	const activeSession = session('session-1', 'thread-1');
	let value = thread('planning');
	value.turns[0]!.instructions = taskInstructions('plan');
	const fake = fakeApi({ sessions: [activeSession], thread: () => value });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	value = { ...value, sequence: value.sequence + 1, turns: [{ ...value.turns[0]!, instructions: undefined }] };
	fake.emitReady();
	await waitFor(() => model.thread?.sequence === value.sequence);

	await model.send('Continue planning');
	assert.ok(!('mode' in fake.turnStartRequests[0]!));
	assert.deepEqual(fake.turnStartRequests[0]!.input, [{ type: 'text', text: 'Continue planning' }]);
});

test('ChatWidgetModel retries a Debug request with its task command', async () => {
	const activeSession = session('session-1', 'thread-1');
	const value = threadWithFailure('providerUnavailable', true);
	value.turns[0]!.instructions = taskInstructions('debug');
	value.turns[0]!.items = [{ type: 'userMessage', itemId: 'request', turnId: 'turn-1', text: 'Find the failure' }];
	const fake = fakeApi({ sessions: [activeSession], thread: () => value });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();

	await model.retryFailedTurn('turn-1');
	assert.ok(!('mode' in fake.turnStartRequests[0]!));
	assert.deepEqual(fake.turnStartRequests[0]!.input, [{ type: 'text', text: '/debug Try again.' }]);
});

function testLayoutService(chatVisible = true): IWorkbenchLayoutService {
	let partSize = new Dimension(380, 600);
	const visibility = new Emitter<WorkbenchPartVisibilityChangeEvent>();
	const visibleParts = new Set<WorkbenchPartId>(chatVisible ? ['chat'] : []);
	const updateVisibility = (partId: WorkbenchPartId, visible: boolean): void => {
		if (visible === visibleParts.has(partId)) return;
		if (visible) visibleParts.add(partId);
		else visibleParts.delete(partId);
		visibility.fire({ partId, visible });
	};
	const layout: Partial<IWorkbenchLayoutService> = {
		mainContainerDimension: new Dimension(1440, 900),
		isAuxiliaryBarMaximized: () => false,
		isEditorHiddenByChat: () => false,
		hasFocus: () => false,
		getPartSize: () => partSize,
		setPartSize: (_partId, size) => { partSize = new Dimension(size.width, size.height); },
		onDidChangePartVisibility: visibility.event,
		isPartVisible: (partId) => visibleParts.has(partId),
		showPart: (partId) => updateVisibility(partId, true),
		hidePart: (partId) => updateVisibility(partId, false),
	};
	return layout as IWorkbenchLayoutService;
}

const testChatPartService = {
	_serviceBrand: undefined,
	getPartId: (location: ViewContainerLocation): WorkbenchPartId => {
		switch (location) {
			case ViewContainerLocation.Sidebar: return 'sidebar';
			case ViewContainerLocation.Panel: return 'panel';
			case ViewContainerLocation.AuxiliaryBar: return 'auxiliarybar';
			case ViewContainerLocation.Chat: return 'chat';
		}
	},
} as IPaneCompositePartService;

function fakeApi(options: FakeOptions = {}): {
	readonly api: IWorkbenchHost;
	readonly archiveRequests: readonly SessionMutationParams[];
	readonly stopRequests: readonly SessionMutationParams[];
	readonly createSessionRequests: readonly SessionCreateParams[];
	readonly createThreadRequests: readonly SessionOperationInput<'createThread'>[];
	readonly turnStartRequests: readonly SessionOperationInput<'startTurn'>[];
	readonly queuedRequests: readonly QueueEnqueueParams[];
	readonly advisorRequests: readonly SessionOperationInput<'configureAdvisor'>[];
	readonly consultRequests: readonly SessionOperationInput<'consultAdvisor'>[];
	readonly turnCompactRequests: readonly SessionOperationInput<'compactContext'>[];
	readonly turnSteerRequests: readonly SessionOperationInput<'steerTurn'>[];
	readonly modelListRequests: readonly undefined[];
	readonly skillListRequests: readonly (string | undefined)[];
	readonly providerModelRequests: readonly string[];
	readonly providerKeyRequests: readonly { readonly connection: string; readonly apiKey: string; }[];
	readonly modelRequests: readonly { readonly commandId: string; readonly model: ModelRef; }[];
	readonly savedAdvisorDefaults: readonly (AdvisorConfig | null)[];
	readonly emit: (notification: ServerNotification) => void;
	readonly emitReady: () => void;
} {
	const listeners = new Set<(notification: ServerNotification) => void>();
	const sessionEvents = createAppServerAgentSessionService({
		onNotification(listener: (notification: ServerNotification) => void) {
			listeners.add(listener);
			return toDisposable(() => { listeners.delete(listener); });
		},
	} as AppServerProtocolClient);
	const connectionListeners = new Set<(state: 'ready') => void>();
	let connectionGeneration = 1;
	let modelDefaults = { revision: 1, model: null as ModelRef | null, reasoningEffort: null as import('../../../platform/models/common/agentModels.js').ModelReasoningEffort | null };
	const archiveRequests: SessionMutationParams[] = [];
	const stopRequests: SessionMutationParams[] = [];
	const createSessionRequests: SessionCreateParams[] = [];
	const createThreadRequests: SessionOperationInput<'createThread'>[] = [];
	const turnStartRequests: SessionOperationInput<'startTurn'>[] = [];
	const queuedRequests: QueueEnqueueParams[] = [];
	const advisorRequests: SessionOperationInput<'configureAdvisor'>[] = [];
	const consultRequests: SessionOperationInput<'consultAdvisor'>[] = [];
	const turnCompactRequests: SessionOperationInput<'compactContext'>[] = [];
	const turnSteerRequests: SessionOperationInput<'steerTurn'>[] = [];
	const modelListRequests: undefined[] = [];
	const skillListRequests: (string | undefined)[] = [];
	const providerModelRequests: string[] = [];
	const providerKeyRequests: { connection: string; apiKey: string; }[] = [];
	let providers = options.providers?.map(provider => ({ ...provider })) ?? [];
	const modelRequests: { readonly commandId: string; readonly model: ModelRef; }[] = [];
	const savedAdvisorDefaults: (AdvisorConfig | null)[] = [];
	let advisorDefault: AdvisorConfig | null = options.advisorDefault ?? null;
	const currentThread = () => options.thread?.() ?? thread();
	const currentSession = (sessionId: string): ISession => options.sessions?.find(candidate => candidate.sessionId === sessionId)
		?? (options.createThread?.session.sessionId === sessionId ? options.createThread.session : undefined)
		?? (options.createSession?.sessionId === sessionId ? options.createSession : undefined)
		?? session(sessionId);
	const api = {
		turnChanges: createAppServerTurnChangesApi({
			onNotification: (listener: (event: ServerNotification) => void) => { listeners.add(listener); return toDisposable(() => listeners.delete(listener)); },
		} as AppServerProtocolClient),
		accounts: { read: async () => ({ revision: '1', accounts: [] }) },
		appServer: {
			isAvailable: true,
			get connectionGeneration() { return connectionGeneration; },
			getConnectionState: async () => 'ready' as const,
			getSlashCommands: async () => options.slashCommands ?? [],
			onConnectionState: (next: (state: 'ready') => void) => {
				connectionListeners.add(next);
				return { dispose: () => { connectionListeners.delete(next); } };
			},
		},
		session: {
			listAgents: async () => {
				if (options.agentListFails?.()) throw new Error('Agent list unavailable');
				return { agents: (options.agents ?? []).map(agent => ({ name: agent.name, description: agent.description, source: { type: 'directory' as const, id: agent.sourceId } })) };
			},
			list: async () => ({ sessions: (options.sessions ?? []).map(sessionDto) }),
			onDidChangeSession: sessionEvents.onDidChangeSession,
			onDidDeleteSession: sessionEvents.onDidDeleteSession,
			subscribeCatalog: async () => ({ sessions: (options.sessions ?? []).map(sessionDto) }),
			unsubscribeCatalog: async () => undefined,
			readCatalog: async ({ sessionId }: { sessionId: string; }) => ({ session: sessionDto(currentSession(sessionId)) }),
			read: async ({ sessionId }: { sessionId: string; }) => ({
				session: sessionDto(currentSession(sessionId)),
			}),
			subscribe: async ({ sessionId }: { sessionId: string; }) => ({
				session: sessionDto(currentSession(sessionId)),
				updates: [],
				threadSnapshots: [],
				agentTree: { roots: [] },
			}),
			unsubscribe: async () => undefined,
			create: async (params: SessionCreateParams) => {
				createSessionRequests.push(params);
				if (options.createSessionError) throw options.createSessionError;
				const created = options.createSession ?? options.createThread?.session ?? session('created', 'created-thread');
				// Legacy fixtures kept root creation in createThread; the real create API is atomic.
				const chats = created.chats.get().length ? created.chats.get() : (options.createThread?.session ?? session(created.sessionId, 'created-thread')).chats.get();
				return { session: sessionDto(copySession(created, { chats })) };
			},
			createThread: async (params: SessionOperationInput<'createThread'>) => {
				createThreadRequests.push(params);
				const created = options.createThread ?? {
					session: session('created', 'created-thread'),
					threadId: 'created-thread',
				};
				return { ...created, session: sessionDto(created.session) };
			},
			archive: async (params: SessionMutationParams) => {
				archiveRequests.push(params);
				const archived = options.sessions?.find(
					({ sessionId }) => sessionId === params.sessionId,
				) ?? session(params.sessionId);
				return {
					session: {
						...sessionDto(archived),
						status: 'archived' as const,
					},
				};
			},
			stop: async (params: SessionMutationParams) => {
				stopRequests.push(params);
				const stopped = options.sessions?.find(
					({ sessionId }) => sessionId === params.sessionId,
				) ?? session(params.sessionId);
				return {
					session: {
						...sessionDto(stopped),
						status: 'archived' as const,
					},
				};
			},
		},
		model: {
			onDidChangeModels: createAppServerAgentModelsService({
				onNotification: (listener: (notification: ServerNotification) => void) => {
					listeners.add(listener);
					return toDisposable(() => { listeners.delete(listener); });
				},
			} as unknown as AppServerProtocolClient).onDidChangeModels,
			readModelAvailability: options.readModelAvailability ?? (async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' })),
			readDefaults: async () => modelDefaults,
			configureDefaults: async (update: import('../../../platform/models/common/agentModels.js').AgentModelDefaultsUpdate, expectedRevision: number) => {
				assert.equal(expectedRevision, modelDefaults.revision);
				modelDefaults = { revision: modelDefaults.revision + 1, model: update.model === undefined ? modelDefaults.model : update.model, reasoningEffort: update.reasoningEffort === undefined ? modelDefaults.reasoningEffort : update.reasoningEffort };
			},
			setModelPreferences: async () => { },
			listModels: async () => {
				modelListRequests.push(undefined);
				return agentModelCatalog((options.models ?? []).map(entry => createTestModel({
					model: entry.model, display_name: entry.displayName,
					context_window: entry.contextWindow ?? null,
					default_reasoning_effort: entry.defaultReasoningEffort ?? null,
					effective_reasoning_effort: entry.effectiveReasoningEffort,
					supported_reasoning_efforts: (entry.supportedReasoningEfforts ?? []).map(option => ({ ...option, description: option.description ?? null })),
				})));
			},
			listProviders: async () => ({ providers: providers.map(provider => ({ ...provider })) }),
			listProviderModels: async (connection: string) => {
				providerModelRequests.push(connection);
				return (await agentModelCatalog((options.providerModels?.[connection] ?? []).map(entry => createTestModel({ model: entry.model, display_name: entry.displayName })))).models;
			},
			setProviderApiKey: async ({ connection, apiKey }: { connection: string; apiKey: string; }) => {
				providerKeyRequests.push({ connection, apiKey });
				providers = providers.map(entry => entry.connection === connection ? { ...entry, apiKeyConfigured: true, active: true, configured: true, ready: true } : entry);
				return { connection, apiKeyConfigured: true };
			},
			readAdvisorDefault: async () => advisorDefault,
			setAdvisorDefault: async ({ advisor }: { readonly advisor: AdvisorConfig | null; }) => {
				advisorDefault = advisor;
				savedAdvisorDefaults.push(advisor);
			},
			readModel: async () => options.sessions?.find(session => session.model.get())?.model.get() ?? null,
			setModel: async (params: { readonly commandId: string; readonly model: ModelRef; }) => {
				modelRequests.push(params);
			},
		},
		skills: {
			onDidChangeSkills: Event.None, readTextResource: async () => { throw new Error('No Skill body in this test fixture'); },
			list: async (_reload: string, sessionId?: string) => { skillListRequests.push(sessionId); return { generation: 1, skills: options.skills ?? [] }; },
		},
		thread: {
			...createAppServerAgentThreadService({ get generation() { return connectionGeneration; }, onNotification: (listener: (event: ServerNotification) => void) => { listeners.add(listener); return toDisposable(() => listeners.delete(listener)); } } as AppServerProtocolClient),
			readContext: async () => ({
				context: {
					estimatedTokens: 200, estimatorRevision: 'test', model: { provider: 'test', model: 'test-model' },
					compactionPolicy: { mode: 'summary', summaryTokens: 100, recentTokens: 100 },
					allocation: { contextWindow: 1000, autoCompactWindow: 1000, autoCompactAt: 800, autoCompactBuffer: 0, reservedOutput: 100, safetyMargin: 100 },
					categories: [{ category: 'conversation', tokens: 200, sources: [] }], latestRequest: { usedTokens: 180, source: 'estimated' },
				}, toolDefinitions: []
			}),
			configureAdvisor: async (params: SessionOperationInput<'configureAdvisor'>) => { advisorRequests.push(params); return { sequence: params.expectedSequence + 1 }; },
			read: async () => {
				const value = currentThread();
				return { thread: projectTestThread(value), transcript: transcript(value) };
			},
			subscribe: async () => ({
				thread: projectTestThread(currentThread()),
				transcript: transcript(currentThread()),
				updates: [],
			}),
			unsubscribe: async () => undefined,
		},
		turn: {
			onDidChangeQueue: createAppServerAgentTurnService({
				onNotification: (listener: (event: ServerNotification) => void) => { listeners.add(listener); return toDisposable(() => listeners.delete(listener)); },
			} as AppServerProtocolClient).onDidChangeQueue,
			enqueue: async (params: QueueEnqueueParams) => { queuedRequests.push(params); return {}; },
			listQueued: async () => ({ messages: [] }),
			consultAdvisor: async (params: SessionOperationInput<'consultAdvisor'>) => { consultRequests.push(params); return { turnId: 'advisor-turn', sequence: params.expectedSequence + 1 }; },
			start: async (params: SessionOperationInput<'startTurn'>) => {
				turnStartRequests.push(params);
				const error = options.startTurnError?.();
				if (error) throw error;
				return { turnId: 'turn-started', sequence: 2 };
			},
			compact: async (params: SessionOperationInput<'compactContext'>) => {
				turnCompactRequests.push(params);
				return { turnId: 'turn-compact', sequence: params.expectedSequence + 2 };
			},
			steer: async (params: SessionOperationInput<'steerTurn'>) => {
				turnSteerRequests.push(params);
				return { turnId: params.turnId, sequence: params.expectedSequence + 2 };
			},
			interrupt: async () => ({ sequence: 3 }),
			resolveInteraction: async () => ({ sequence: 3 }),
		},
		events: {
			subscribe: (next: (notification: ServerNotification) => void) => {
				listeners.add(next);
				return { dispose: () => { listeners.delete(next); } };
			},
		},
	} as unknown as IWorkbenchHost;
	return {
		api,
		archiveRequests,
		stopRequests,
		createSessionRequests,
		createThreadRequests,
		turnStartRequests,
		queuedRequests,
		advisorRequests,
		consultRequests,
		turnCompactRequests,
		turnSteerRequests,
		modelListRequests,
		skillListRequests,
		providerModelRequests,
		providerKeyRequests,
		modelRequests,
		savedAdvisorDefaults,
		emit: (notification) => {
			for (const listener of listeners) listener(notification);
		},
		emitReady: () => {
			connectionGeneration++;
			for (const listener of connectionListeners) listener('ready');
		},
	};
}

function session(
	id: string,
	threadId?: string,
	title = `Session ${id}`,
): ISession {
	return createSession({
		sessionId: id,
		title,
		status: 'active',
		nextApprovalMode: 'manual',
		chats: threadId
			? [{ threadId, origin: { type: 'root' }, status: 'active' }]
			: [],
	});
}

function sessionDto(value: ISession): SessionDto {
	return {
		access: 'workspace', sessionId: value.sessionId,
		title: value.title.get(),
		status: (value.isArchived.get() ? 'archived' : 'active'),
		model: value.model.get(),
		manager: { status: 'idle', statusChangedAtUnixMs: 0 },
		threads: value.chats.get().map(chat => ({
			threadId: chat.threadId,
			title: `Thread ${chat.threadId}`,
			createdAtUnixMs: 0,
			completedTurnDurationMs: 0,
			usage: emptyUsage(),
			status: (chat.isArchived.get() ? 'archived' : 'active'),
			...((origin) => origin.type === 'root' ? {} : {
				parentThreadId: origin.parentThreadId,
				...(origin.type === 'fork' || origin.type === 'rewind' ? { forkedFromId: origin.parentThreadId } : {}),
			})(chat.origin.get()),
		})),
	};
}

function thread(agentText?: string): Thread {
	return {
		advisor: { type: 'default' },
		agentId: 'agent-1',
		origin: { type: 'root' },
		hookRuns: [],
		referenceCost: { knownAmounts: [], complete: true },
		sessionId: 'session-1',
		threadId: 'thread-1',
		title: 'Main',
		status: 'active',
		sequence: agentText ? 4 : 1,
		usage: emptyUsage(),
		turns: agentText
			? [{
				turnId: 'turn-1',
				status: 'completed',
				kind: 'coding',
				toolMode: 'direct',
				approvalMode: 'manual',
				usage: emptyUsage(),
				items: [{
					type: 'agentMessage',
					itemId: 'item-1',
					turnId: 'turn-1',
					text: agentText,
				}],
			}]
			: [],
	};
}

function taskInstructions(taskCommand: Exclude<TaskExecution, 'agent'>): TurnInstructions {
	return { owner: 'ash', id: taskCommand, revision: '1', body: 'Run the requested task.', taskCommand };
}

function projectTestThread(value: Thread) {
	return { ...value, turns: value.turns.map(turn => ({ ...turn, execution: turn.instructions?.taskCommand ?? 'agent' as const })) };
}

function transcript(value: Thread): ThreadTranscriptSnapshot {
	return {
		sessionId: value.sessionId,
		threadId: value.threadId,
		durableSequence: value.sequence,
		revision: value.sequence,
		entries: value.turns.flatMap((turn) => [
			...turn.items.map((item) => ({ type: 'item' as const, entryId: `item:${item.itemId}`, turnId: turn.turnId, item, transient: false })),
			...(turn.plan ? [{ type: 'turnPlan' as const, entryId: `turn-plan:${turn.turnId}`, turnId: turn.turnId, plan: turn.plan }] : []),
			...(turn.error ? [{ type: 'turnError' as const, entryId: `turn-error:${turn.turnId}`, turnId: turn.turnId, error: turn.error }] : []),
		]),
	};
}

/** A paged server fixture with independent snapshot and transcript cursors. */
function pagedChatFixture(initialCount = 65) {
	let count = initialCount;
	let sequence = initialCount;
	const requests: { type: 'read' | 'subscribe'; history?: import('../../../platform/agentHost/common/agent.js').ThreadSnapshotHistory; afterSequence?: number; }[] = [];
	const full = () => ({
		...thread(), sequence,
		turns: Array.from({ length: count }, (_, index) => {
			const turnId = `turn-${index + 1}`;
			return { ...thread('fixture').turns[0]!, turnId, items: [{ type: 'agentMessage' as const, itemId: `answer-${index + 1}`, turnId, text: `Answer ${index + 1}` }] };
		}),
	});
	const page = (history?: import('../../../platform/agentHost/common/agent.js').ThreadSnapshotHistory): import('../../../platform/agentHost/common/agent.js').ThreadRead => {
		const value = full();
		const end = history?.type === 'before' ? value.turns.findIndex(turn => turn.turnId === history.turnId) : count;
		assert.ok(end >= 0, 'the requested cursor must exist');
		const start = history ? Math.max(0, end - history.turnLimit) : 0;
		const visible = { ...value, turns: value.turns.slice(start, end).map(turn => ({ ...turn, execution: turn.instructions?.taskCommand ?? 'agent' as const })) };
		return {
			thread: visible,
			transcript: { sessionId: visible.sessionId, threadId: visible.threadId, durableSequence: sequence, revision: history?.type === 'before' ? 0 : sequence, entries: visible.turns.flatMap(turn => turn.items.map(item => ({ type: 'item' as const, entryId: `item:${item.itemId}`, turnId: turn.turnId, item, transient: false }))) },
			history: history ? { hasOlderTurns: start > 0, oldestTurnId: visible.turns[0]?.turnId } : undefined,
		};
	};
	const active = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [active], thread: full });
	const api: IWorkbenchHost = {
		...fake.api,
		thread: {
			...fake.api.thread,
			read: async ({ history }) => { requests.push({ type: 'read', history }); return page(history); },
			subscribe: async ({ history, afterSequence }) => { requests.push({ type: 'subscribe', history, afterSequence }); return { ...page(history), updates: [] }; },
		},
	};
	return { active, fake, api, requests, page, setCount(value: number) { count = value; sequence = Math.max(sequence + 1, value); } };
}

test('bounded Chat pages are requested by cursor and retain every message in chronological order', async () => {
	const fixture = pagedChatFixture();
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	assert.deepEqual(fixture.requests, [{ type: 'subscribe', afterSequence: 0, history: { type: 'latest', turnLimit: 20, previewToolResults: true } }]);
	assert.equal(model.items.length, 20);
	while (model.olderHistory) await model.loadOlderHistory();
	assert.deepEqual(model.items.map(item => item.text), Array.from({ length: 65 }, (_, index) => `Answer ${index + 1}`));
	assert.deepEqual(fixture.requests.slice(1).map(request => request.history), ['turn-46', 'turn-26', 'turn-6'].map(turnId => ({ type: 'before', turnId, turnLimit: 20, previewToolResults: true })));
});

test('bounded Chat pagination coalesces clicks without replacing live transcript revisions', async () => {
	const fixture = pagedChatFixture();
	const delayed = new DeferredPromise<ReturnType<typeof fixture.page>>();
	fixture.api.thread.read = async params => {
		assert.equal(params.history?.type, 'before');
		return delayed.p;
	};
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const pending = model.loadOlderHistory();
	assert.equal(model.loadOlderHistory(), pending);
	const emit = (revision: number, text: string) => fixture.fake.emit({
		method: 'session/thread/transcript/update', params: {
			sessionId: 'session-1', threadId: 'thread-1', durableSequence: 65, revision,
			changes: [{ type: 'upsert', entry: { type: 'item', entryId: 'item:stream', turnId: 'turn-65', item: { type: 'agentMessage', itemId: 'stream', turnId: 'turn-65', text }, transient: true } }],
		}
	});
	emit(66, 'Live first');
	await delayed.complete(fixture.page({ type: 'before', turnId: 'turn-46', turnLimit: 20 }));
	await pending;
	emit(67, 'Live second');
	assert.equal(model.thread?.turns.length, 40);
	assert.equal(model.items.at(-1)?.text, 'Live second');
	assert.equal(model.items.filter(item => item.text.startsWith('Live')).length, 1);
	assert.equal(model.inputState.inputBlocked, false);
});

test('bounded Chat refresh and reconnect preserve loaded pages and fill multi-page replay gaps', async () => {
	const fixture = pagedChatFixture();
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.loadOlderHistory();
	fixture.setCount(66);
	fixture.fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 66, update: { type: 'committed', event: { type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-66' } } } });
	await waitFor(() => model.thread?.sequence === 66);
	assert.deepEqual(model.items.map(item => item.text), Array.from({ length: 41 }, (_, index) => `Answer ${index + 26}`));
	fixture.setCount(111);
	fixture.fake.emitReady();
	await waitFor(() => model.thread?.sequence === 111 && model.state === 'ready');
	assert.deepEqual(model.items.map(item => item.text), Array.from({ length: 86 }, (_, index) => `Answer ${index + 26}`));
	assert.ok(fixture.requests.filter(request => request.history?.type === 'before').length >= 3);
	assert.equal(fixture.requests.filter(request => request.type === 'subscribe').at(-1)?.afterSequence, 66);
	await model.loadOlderHistory();
	assert.equal(model.items[0]?.text, 'Answer 6');
});

test('bounded Chat pagination failures retain content, allow sending and retry the same cursor', async () => {
	const fixture = pagedChatFixture();
	const read = fixture.api.thread.read;
	let fail = true;
	fixture.api.thread.read = params => {
		if (fail) return Promise.reject(new Error('Synthetic page failure'));
		return read(params);
	};
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.loadOlderHistory();
	assert.match(model.olderHistory?.error ?? '', /Synthetic page failure/);
	assert.equal(model.items.length, 20);
	assert.equal(model.inputState.inputBlocked, false);
	fail = false;
	await model.loadOlderHistory();
	assert.equal(model.items.length, 40);
	assert.equal(model.olderHistory?.error, undefined);
});

for (const retryFails of [false, true]) {
	test(`bounded Chat refreshes a retired pagination anchor and retries only once (${retryFails ? 'second rejection' : 'success'})`, async () => {
		const fixture = pagedChatFixture();
		const read = fixture.api.thread.read;
		fixture.api.thread.read = async params => {
			if (params.history?.type === 'before' && (params.history.turnId === 'turn-46' || retryFails)) {
				fixture.requests.push({ type: 'read', history: params.history });
				throw new ChatHistoryAnchorError('InvalidParams');
			}
			return read(params);
		};
		using chat = createChatService(fixture.api);
		using sessions = new SessionsManagementService(fixture.api);
		using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
		await model.initialize();
		fixture.setCount(44);
		await model.loadOlderHistory();
		assert.deepEqual(fixture.requests.slice(1).map(request => request.history), [
			{ type: 'before', turnId: 'turn-46', turnLimit: 20, previewToolResults: true },
			{ type: 'latest', turnLimit: 20, previewToolResults: true },
			{ type: 'before', turnId: 'turn-25', turnLimit: 20, previewToolResults: true },
		]);
		assert.deepEqual(model.items.map(item => item.text), Array.from({ length: retryFails ? 20 : 40 }, (_, index) => `Answer ${index + (retryFails ? 25 : 5)}`));
		assert.equal(model.olderHistory?.loading, false);
		assert.equal(!!model.olderHistory?.error, retryFails);
		assert.equal(model.inputState.inputBlocked, false);
	});
}

test('bounded Chat discards a retired page after A-B-A navigation and disposal', async () => {
	const fixture = pagedChatFixture();
	const pending = new DeferredPromise<ReturnType<typeof fixture.page>>();
	fixture.api.thread.read = () => pending.p;
	fixture.api.thread.subscribe = async ({ threadId, history }) => {
		const result = fixture.page(history);
		return { ...result, thread: { ...result.thread, threadId }, transcript: { ...result.transcript, threadId }, updates: [] };
	};
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const page = model.loadOlderHistory();
	await nextTask();
	await model.selectThread({ session: fixture.active, threadId: 'thread-2' });
	await model.selectThread({ session: fixture.active, threadId: 'thread-1' });
	await pending.complete(fixture.page({ type: 'before', turnId: 'turn-46', turnLimit: 20 }));
	await page;
	assert.equal(model.items.length, 20);
	assert.equal(model.olderHistory?.loading, false);
	model.dispose();
	await model.loadOlderHistory();
	assert.equal(model.items.length, 0);
});

test('bounded Chat retains and submits an offered approval outside its visible history window', async () => {
	const fixture = pagedChatFixture();
	const resolved: unknown[] = [];
	fixture.api.turn.resolveInteraction = async params => { resolved.push(params); return { sequence: 66 }; };
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const interaction = { requestId: 'old-approval', request: { type: 'approval' as const, request: { actionDigest: 'digest', policyRevision: 'policy', reason: 'Write fixture', allowedDecisions: ['approveOnce' as const, 'decline' as const], capabilities: [{ kind: 'fileWrite' as const, scope: '/fixture' }] } } };
	fixture.fake.emit({ method: 'agent/request', params: { sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1', interaction } });
	await chat.subscribeThread('session-1', 'thread-1', 65, model, { type: 'latest', turnLimit: 20 });
	assert.equal(model.interaction?.requestId, 'old-approval');
	await model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } });
	assert.equal(resolved.length, 1);
	assert.deepEqual({ ...(resolved[0] as object), commandId: undefined }, { commandId: undefined, sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1', requestId: 'old-approval', expectedSequence: 65, response: { type: 'approval', response: { decision: 'approveOnce' } } });
	fixture.fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 66, update: { type: 'committed', event: { type: 'interactionResolved', threadId: 'thread-1', turnId: 'turn-1', requestId: 'old-approval', response: { type: 'approval', response: { decision: 'approveOnce' } } } } } });
	assert.equal(model.interaction, undefined);
});

test('bounded Chat applies durable replay after its snapshot and retains the overlapping tail', async () => {
	const fixture = pagedChatFixture();
	fixture.api.thread.subscribe = async ({ history }) => {
		const snapshot = fixture.page(history);
		fixture.setCount(66);
		return { ...snapshot, updates: [{ sessionId: 'session-1', threadId: 'thread-1', durableSequence: 66, update: { type: 'committed', event: { type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-66' } } }] };
	};
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await waitFor(() => model.thread?.sequence === 66);
	assert.deepEqual(model.items.map(item => item.text), Array.from({ length: 21 }, (_, index) => `Answer ${index + 46}`));
	assert.ok(fixture.requests.some(request => request.type === 'read' && request.history?.type === 'latest'));
});

test('bounded Chat deduplicates speech across pages and retains its older item anchors after refresh', async () => {
	const fixture = pagedChatFixture();
	const read = fixture.api.thread.read;
	fixture.api.thread.read = async params => {
		const page = await read(params);
		const first = page.thread.turns[0]!;
		const speech = (id: string, afterItemId: string | null): ThreadTranscriptEntry => ({ type: 'voiceTranscript', entryId: id, transcript: { itemId: id, voiceSessionId: 'voice', mediaEpoch: 1, speaker: 'user', text: id, startMs: 0, endMs: 10, afterItemId } });
		return { ...page, transcript: { ...page.transcript, entries: [speech('global-speech', null), ...page.transcript.entries, speech(`speech-${first.turnId}`, first.items[0]!.itemId)] } };
	};
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.loadOlderHistory();
	await model.loadOlderHistory();
	fixture.setCount(66);
	fixture.fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 66, update: { type: 'committed', event: { type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-66' } } } });
	await waitFor(() => model.thread?.sequence === 66);
	assert.equal(model.items.filter(item => item.text === 'global-speech').length, 1);
	assert.ok(model.items.some(item => item.text === 'speech-turn-26'));
	assert.ok(model.items.some(item => item.text === 'speech-turn-6'));
	assert.equal(model.thread?.turns.length, 61);
});

test('bounded Chat cannot erase a newer tail when an older read has a newer streaming revision', async () => {
	const fixture = pagedChatFixture();
	const pending = new DeferredPromise<ReturnType<typeof fixture.page>>();
	let reads = 0;
	fixture.api.thread.read = async ({ history }) => ++reads === 1 ? pending.p : fixture.page(history);
	using chat = createChatService(fixture.api);
	using sessions = new SessionsManagementService(fixture.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: fixture.active, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const complete = (sequence: number) => fixture.fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', threadId: 'thread-1', turnId: `turn-${sequence}` } } } });
	fixture.setCount(66);
	const older = fixture.page({ type: 'latest', turnLimit: 20 });
	complete(66);
	await waitFor(() => reads === 1);
	fixture.setCount(67);
	complete(67);
	await nextTask();
	assert.equal(reads, 1);
	await pending.complete({ ...older, transcript: { ...older.transcript, revision: 68 } });
	await waitFor(() => model.thread?.sequence === 67);
	assert.equal(reads, 2);
	assert.equal(model.items.at(-1)?.text, 'Answer 67');
	assert.equal(model.thread?.sequence, 67);
});

function failedTurn(code: TurnError['code'], retryable: boolean, message = 'Turn failed'): Omit<Thread['turns'][number], 'items'> & { execution: 'agent'; items: []; } {
	return {
		turnId: 'turn-1',
		status: 'failed',
		execution: 'agent',
		kind: 'coding',
		toolMode: 'direct',
		approvalMode: 'manual',
		usage: emptyUsage(),
		items: [],
		error: { code, message, retryable },
	};
}

function threadWithFailure(code: TurnError['code'], retryable: boolean, sequence = 3): Thread {
	return {
		advisor: { type: 'default' },
		agentId: 'agent-1',
		origin: { type: 'root' },
		hookRuns: [],
		referenceCost: { knownAmounts: [], complete: true },
		sessionId: 'session-1',
		threadId: 'thread-1',
		title: 'Main',
		status: 'active',
		sequence,
		usage: emptyUsage(),
		turns: [failedTurn(code, retryable)],
	};
}

function emptyUsage(): Thread['usage'] {
	return {
		modelInvocations: 0,
		inputTokens: { reported: 0, complete: true },
		outputTokens: { reported: 0, complete: true },
		cachedInputTokens: { reported: 0, complete: true },
		cacheWriteInputTokens: { reported: 0, complete: true },
		reasoningTokens: { reported: 0, complete: true },
	};
}

function typeChatText(targetWindow: typeof browserEnvironment.window, input: HTMLTextAreaElement, text: string): void {
	input.value = text;
	input.dispatchEvent(new targetWindow.Event('input', { bubbles: true }));
}

function nextTask(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForSessionsTree(pane: InstanceType<typeof SessionChatViewPane>): Promise<HTMLElement> {
	pane.setVisible(true);
	const sidebar = pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	const tree = sidebar.querySelector<HTMLElement>('[role="tree"]')!;
	const empty = sidebar.querySelector<HTMLElement>('.ash-agent-sessions-empty')!;
	await waitFor(() => tree.getAttribute('aria-busy') === 'false' && empty.hidden === true);
	return tree;
}

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		if (predicate()) return;
		await nextTask();
	}
	assert.fail('Timed out waiting for Chat view state');
}

function currentQuickPickItems(quickInput: IQuickInputService): readonly IQuickPickItem[] {
	const picker = quickInput.currentQuickInput;
	assert.equal(picker?.type, QuickInputType.QuickPick);
	// Command tests observe the catalog; virtualized rows need a browser with layout.
	return (picker as IQuickPick<IQuickPickItem>).items.filter((item): item is IQuickPickItem => !('type' in item));
}

function testDialogService(): IDialogService {
	return {
		_serviceBrand: undefined,
		onWillShowDialog: Event.None,
		onDidShowDialog: Event.None,
		about: async () => { throw new Error('Unexpected about dialog'); },
		info: async () => { },
		warn: async () => { },
		error: async () => { },
		confirm: async () => ({ confirmed: false }),
		input: async () => { throw new Error('Unexpected input dialog'); },
		prompt: async () => { throw new Error('Unexpected prompt'); },
	};
}


test('Audio history identifies the sender and recording duration', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using list = createChatListWidget(dom.window.document.body);
	list.render([chatListItem({
		type: 'userAudioAttachment', itemId: 'audio', turnId: 'turn',
		attachment: { contentDigest: 'sha256:audio', mediaType: 'wav', encodedBytes: 32044, durationMs: 1001 },
	})]);
	assert.equal(list.element.querySelector('.ash-chat-item-label')!.textContent, 'You');
	assert.equal(list.element.querySelector('figcaption')!.textContent, 'Audio (2 seconds)');
	assert.equal(list.element.querySelector('audio')!.controls, true);
	assert.equal(list.element.querySelector('.ash-chat-item button')!.textContent, 'Load audio');
	dom.window.close();
});


test('Advisor question consults directly without starting the worker', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({
		sessions: [activeSession],
		advisorDefault: { model: { provider: 'openai', model: 'reviewer' }, enabled: true, maxCalls: 3, maxOutputTokens: 2048 },
		thread: () => ({ ...thread('previous answer'), advisor: { type: 'off' } }),
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.executeServerCommand('advisor', 'Check src/app.rs cancellation');
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(fake.advisorRequests.length, 0);
	assert.equal(fake.consultRequests[0]?.question, 'Check src/app.rs cancellation');
	assert.equal(fake.consultRequests[0]?.threadId, 'thread-1');
});

test('Advisor without a configured model keeps an untitled chat', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	const untitled = sessions.createNewSession().composer!;
	using model = createWidgetModel(chat, { kind: 'untitled', session: untitled }, sessions);
	await model.initialize();
	await assert.rejects(model.executeServerCommand('advisor', 'Check cancellation'), /Configure an advisor model in Chat Settings/);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.consultRequests.length, 0);
});

test('Selecting a custom Agent in a new Chat creates the Session with its exact authorized source', async () => {
	const agent = { name: 'reviewer', description: 'Reviews changes', sourceId: 'directory-1' };
	const fake = fakeApi({
		agents: [agent],
		createSession: session('session-1'),
		createThread: { session: session('session-1', 'thread-1'), threadId: 'thread-1' },
	});
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await model.initialize();

	assert.deepEqual(await model.listAgents(), [agent]);
	model.selectAgent(agent);
	assert.deepEqual(model.inputState.selectedAgent, agent);
	await model.send('Review this change');

	assert.deepEqual(fake.createSessionRequests[0]?.agent, { type: 'exact', source: { type: 'directory', id: 'directory-1' }, name: 'reviewer' });
	assert.deepEqual(fake.turnStartRequests[0]?.input, [{ type: 'text', text: 'Review this change' }]);
	assert.equal(sessions.untitledSessions.length, 0);
});

test('Advisor command selects a model and the off switch preserves its settings', async () => {
	const fake = fakeApi({
		configuredProviders: ['openai'],
		models: [{ model: { provider: 'openai', model: 'reviewer' }, displayName: 'Reviewer' }],
	});
	using chat = createChatService(fake.api);
	await modelsFor(chat).setModelVisible({ provider: 'google', model: 'flash' }, false);
	await modelsFor(chat).setModelVisible({ provider: 'openai', model: 'reviewer' }, true);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await model.initialize();
	await model.executeServerCommand('advisor', 'openai/reviewer');
	assert.equal(fake.savedAdvisorDefaults[0]?.enabled, true);
	await model.executeServerCommand('advisor', 'off');
	assert.deepEqual(fake.savedAdvisorDefaults[1], { ...fake.savedAdvisorDefaults[0], enabled: false });
	await assert.rejects(model.executeServerCommand('advisor', 'Check cancellation'), /Configure an advisor model/);
	await model.executeServerCommand('advisor', 'openai/reviewer');
	assert.deepEqual(fake.savedAdvisorDefaults[2], fake.savedAdvisorDefaults[0]);
	await model.executeServerCommand('advisor', 'clear');
	assert.equal(fake.savedAdvisorDefaults[3], null);
	assert.equal(fake.createSessionRequests.length, 0);
	assert.equal(fake.consultRequests.length, 0);
});

test('Advisor picker toggles Advisor while keeping its selected model', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domCleanup = toDisposable(() => dom.window.close());
	const selected = { model: { provider: 'openai', model: 'reviewer' }, enabled: true, maxCalls: 5, maxOutputTokens: 4096 };
	const fake = fakeApi({ advisorDefault: selected });
	using chat = createChatService(fake.api);
	using contextKeys = new ContextKeyService();
	using quickInput = new TestQuickInputService({ container: dom.window.document.body, contextKeyService: contextKeys });
	using services = new InstantiationService();
	services.registerInstance(IChatService, chat);
	services.registerInstance(ILanguageModelsService, modelsFor(chat));
	services.registerInstance(IQuickInputService, quickInput);
	for (const enabled of [false, true]) {
		using picker = services.createInstance(AdvisorConfigurationPicker);
		await picker.show([]);
		const labels = currentQuickPickItems(quickInput).map(item => item.label);
		assert.ok(labels.includes(enabled ? 'Turn Advisor on' : 'Turn Advisor off'));
		assert.ok(labels.includes('Clear saved Advisor model'));
		const input = dom.window.document.querySelector<HTMLInputElement>('.ash-quick-pick-input input');
		assert.ok(input);
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
		await waitFor(() => fake.savedAdvisorDefaults.length === (enabled ? 2 : 1));
		assert.deepEqual(fake.savedAdvisorDefaults.at(-1), { ...selected, enabled });
	}
});

test('Advisor choices follow model visibility', async () => {
	const fake = fakeApi({
		configuredProviders: ['openai'],
		models: [
			{ model: { provider: 'openai', model: 'reviewer' }, displayName: 'Reviewer' },
			{ model: { provider: 'google', model: 'flash' }, displayName: 'Flash', },
		],
	});
	using chat = createChatService(fake.api);
	await modelsFor(chat).setModelVisible({ provider: 'google', model: 'flash' }, false);
	await modelsFor(chat).setModelVisible({ provider: 'openai', model: 'reviewer' }, true);
	assert.deepEqual((await modelsFor(chat).listAdvisorModels()).map(entry => entry.displayName), ['Reviewer']);
	await modelsFor(chat).setModelVisible({ provider: 'openai', model: 'reviewer' }, false);
	assert.deepEqual(await modelsFor(chat).listAdvisorModels(), []);
});

test('Advisor transcript groups the call and renders advice as a disclosure', () => {
	const entries: readonly ThreadTranscriptEntry[] = [
		{ type: 'item', entryId: 'call', turnId: 'turn', transient: false, item: { type: 'toolCall', itemId: 'call', turnId: 'turn', toolCallId: 'consult', name: 'advisor', argumentsJson: '{"question":"Check cancellation"}' } },
		{ type: 'item', entryId: 'result', turnId: 'turn', transient: false, item: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: 'consult', text: JSON.stringify({ status: 'reviewed', model: { provider: 'test', model: 'reviewer' }, advice: 'Check **cancellation**.', question: 'Check cancellation', sourceSequence: 10, usage: { inputTokens: 120, outputTokens: 8 } }), isError: false } },
	];
	const items = chatTranscriptListItems(entries);
	assert.equal(items.length, 1);
	assert.equal(items[0]?.type, 'advisor');
	const container = document.createElement('div');
	using widget = createChatListWidget(container);
	widget.render(items);
	assert.equal(container.querySelector('summary')?.textContent, 'Advisor · test/reviewer');
	assert.equal(container.querySelector('strong')?.textContent, 'cancellation');
	assert.match(container.textContent ?? '', /120 input · 8 output/);
});

test('reconnection keeps a draft and blocks submission until thread subscription finishes', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	const pending = new DeferredPromise<Awaited<ReturnType<typeof fake.api.thread.subscribe>>>();
	let subscriptions = 0;
	using chat = createChatService({ ...fake.api, thread: { ...fake.api.thread, subscribe: params => ++subscriptions === 1 ? fake.api.thread.subscribe(params) : pending.p } });
	using sessions = new SessionsManagementService(fake.api, undefined, chat);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	using contextView = new BrowserContextViewService(document.body);
	const services = createInputServices(contextView, chat);
	const delegate: ChatInputDelegate = {
		send: text => model.send(text),
		executeCommand: async () => { }, executeServerCommand: async () => { }, interrupt: async () => { },
		selectModel: async () => { }, selectReasoningEffort: async () => { }, selectAutomaticModel: async () => { },
		listAgents: async () => [], selectAgent: () => { },
		openModelSettings: async () => { }, resolveInteraction: async () => { },
	};
	using part = services.createInstance(ChatInputPart, document.body, delegate, { _serviceBrand: undefined } as IContextMenuService, contextView, unavailableAccessibleViewService, notifications, ChatInputEditors, [], { agentPicker: 'visible', modelPickerPosition: 'leading' });
	using changed = model.onDidChange(() => part.render(model.inputState));
	part.render(model.inputState);
	part.appendToDraft('Keep this draft');
	fake.emitReady();
	assert.equal(subscriptions, 2);
	assert.equal(model.inputState.phase, 'loading');
	await part.acceptInput();
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal((await part.captureDraft())?.draft.text, 'Keep this draft');
	await pending.complete(await fake.api.thread.subscribe({ sessionId: 'session-1', threadId: 'thread-1', afterSequence: 0 }));
	await waitFor(() => model.inputState.phase === 'ready');
	assert.equal((await part.captureDraft())?.draft.text, 'Keep this draft');
	await part.acceptInput();
	assert.deepEqual(fake.turnStartRequests.map(request => request.input), [[{ type: 'text', text: 'Keep this draft' }]]);
});

test('Chat Changes refreshes share a pending summary and reread once when durable history advances', async () => {
	const activeSession = session('session-1', 'thread-1');
	let sequence = 1;
	const fake = fakeApi({ sessions: [activeSession], thread: () => ({ ...thread(), sequence }) });
	using chat = createChatService(fake.api);
	const pending = new DeferredPromise<ThreadChangesSummary>();
	let block = false;
	let reads = 0;
	const summary = (value: number): ThreadChangesSummary => ({ sequence: value, revision: String(value), statistics: { files: value, additions: value, deletions: 0 }, repositories: [], warnings: [] });
	chat.readThreadChanges = async () => !block ? summary(sequence) : ++reads === 1 ? pending.p : summary(sequence);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.refreshChanges();
	block = true;
	const first = model.refreshChanges();
	const second = model.refreshChanges();
	const third = model.refreshChanges();
	assert.equal(reads, 1);
	sequence = 2;
	fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-1' } } } });
	await nextTask();
	assert.equal(reads, 1);
	await pending.complete(summary(1));
	await Promise.all([first, second, third]);
	assert.equal(reads, 2);
	assert.equal(model.inputState.changesRevision, '2');
	assert.deepEqual(fake.turnStartRequests, []);
});

test('a disposed Chat model ignores its late Changes summary and starts no new reads', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	await model.refreshChanges();
	const revision = model.inputState.changesRevision;
	const pending = new DeferredPromise<ThreadChangesSummary>();
	let reads = 0;
	chat.readThreadChanges = async () => { reads++; return pending.p; };
	const refreshing = model.refreshChanges();
	model.dispose();
	await pending.complete({ sequence: 1, revision: 'late', statistics: { files: 0, additions: 0, deletions: 0 }, repositories: [], warnings: [] });
	await refreshing;
	await model.refreshChanges();
	assert.equal(reads, 1);
	assert.equal(model.inputState.changesRevision, revision);
});

test('stream updates preserve message order and survive an older refresh snapshot', async () => {
	const activeSession = session('session-1', 'thread-1');
	let currentThread = thread();
	const fake = fakeApi({ sessions: [activeSession], thread: () => currentThread });
	const read = new DeferredPromise<Awaited<ReturnType<typeof fake.api.thread.read>>>();
	let reads = 0;
	using chat = createChatService({ ...fake.api, thread: { ...fake.api.thread, read: () => { reads++; return read.p; } } });
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const timestamp = Date.UTC(2026, 0, 15, 12);
	const emit = (revision: number, itemId: string, text: string, transient = true): void => fake.emit({
		method: 'session/thread/transcript/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 1, revision, changes: [{ type: 'upsert', entry: { type: 'item', entryId: `item:${itemId}`, turnId: 'turn-1', transient, timestamp, item: { type: 'agentMessage', itemId, turnId: 'turn-1', text } } }] },
	});
	const changes: unknown[] = [];
	using presentation = model.onDidChangePresentation(update => changes.push(update));
	let inputChanges = 0;
	using inputSubscription = chatInputStateChanges(model)(() => inputChanges++);
	emit(2, 'first', 'Partial');
	emit(3, 'second', 'Later message');
	assert.equal(inputChanges, 2);
	emit(4, 'first', 'Partial reply');
	assert.equal(inputChanges, 2);
	emit(5, 'first', 'Corrected');
	assert.equal(inputChanges, 3);
	// A revision gap triggers a snapshot read while the first message keeps streaming.
	emit(7, 'gap', 'Not applied');
	await waitFor(() => reads === 1);
	emit(6, 'first', 'Completed', false);
	emit(5, 'first', 'Stale duplicate');
	assert.deepEqual(changes, [undefined, undefined, { previousText: 'Partial', item: { id: 'item:first', type: 'agentMessage', text: 'Partial reply', transient: true, timestamp, fileReferenceDirectory: undefined, citations: undefined } }, undefined, undefined]);
	assert.deepEqual(model.items.map(item => [item.id, item.text, item.transient]), [['item:first', 'Completed', false], ['item:second', 'Later message', true]]);
	await read.complete(await fake.api.thread.read({ sessionId: 'session-1', threadId: 'thread-1' }));
	await nextTask();
	assert.deepEqual(model.items.map(item => item.text), ['Completed', 'Later message']);
	currentThread = thread('Recovered');
	fake.emitReady();
	await waitFor(() => model.inputState.phase === 'ready');
	assert.deepEqual(model.items.map(item => item.text), ['Recovered']);
	emit(4, 'item-1', 'Replayed duplicate');
	assert.deepEqual(model.items.map(item => item.text), ['Recovered']);
});

test('approval capabilities reach the composer only through owner-directed backend offers', async () => {
	const activeSession = session('session-1', 'thread-1');
	const pendingThread = thread('Pending approval');
	const fake = fakeApi({ sessions: [activeSession], thread: () => ({ ...pendingThread, sequence: 2, turns: pendingThread.turns.map(turn => ({ ...turn, status: 'waitingForApproval' })) }) });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const interaction = { requestId: 'approval-1', request: { type: 'approval' as const, request: { actionDigest: 'action', policyRevision: 'policy', reason: 'Review this write', allowedDecisions: ['approveOnce' as const, 'decline' as const], capabilities: [{ kind: 'fileWrite' as const, scope: String.raw`C:\Users\name\file.txt` }] } } };
	fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 2, update: { type: 'committed', event: { type: 'interactionRequested', threadId: 'thread-1', turnId: 'turn-1', interaction } } } });
	assert.equal(model.interaction, undefined);
	fake.emit({ method: 'agent/request', params: { sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1', interaction } });
	assert.deepEqual(model.inputState.interaction?.request, { type: 'approval', request: { reason: interaction.request.request.reason, allowedDecisions: interaction.request.request.allowedDecisions, command: undefined, sessionCommandPrefix: undefined, riskAssessment: undefined, sandboxDenial: undefined, capabilities: interaction.request.request.capabilities } });
	await nextTask();
});

for (const kind of ['Code', 'Cowork', 'Code and Cowork']) {
	test(`${kind} concurrent model visibility saves preserve both enabled rows after reopening`, async () => {
		using configuration = new WorkbenchConfigurationService();
		const entries = ['first', 'second'].map(model => ({ model: { provider: 'custom', model }, displayName: model }));
		await configuration.updateValue(ModelCatalogConfiguration.hiddenModels, entries.map(entry => entry.model));
		const fake = fakeApi({ models: entries });
		using storage = createTestStorage();
		using chat = createChatService(fake.api, configuration, storage);
		using services = new InstantiationService();
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IStorageService, storage);
		const models = modelsFor(chat);
		services.registerInstance(ILanguageModelsService, models);
		using cowork = services.createInstance(NativeChatModelPreferencesService);
		const visibility = kind === 'Code' ? models : cowork;
		const first = visibility.setModelVisible(entries[0]!.model, true);
		const second = (kind === 'Code and Cowork' ? models : visibility).setModelVisible(entries[1]!.model, true);
		await Promise.all([first, second]);
		assert.deepEqual((await models.listModels()).map(entry => entry.model), entries.map(entry => entry.model));
		using restored = createChatService(fake.api, configuration, storage);
		assert.deepEqual((await modelsFor(restored).listModels()).map(entry => entry.model), entries.map(entry => entry.model));
	});
}


test('ChatWidgetModel inherits profile approval and preserves a conversation override across default changes', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using changed = new Emitter<void>();
	let mode: import('../../../platform/agentHost/common/approvalModes.js').ApprovalMode = 'auto';
	const execution: IAgentExecutionSettingsService = { _serviceBrand: undefined, onDidChange: changed.event, read: async () => ({ revision: 1, settings: { approvalMode: mode, commandFileAccess: 'readOnly', commandNetworkAccess: 'denied' } }), configure: async () => { } };
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions, execution);
	await model.initialize();
	assert.equal(model.inputState.approvalMode, 'auto');
	const updated = new Promise<void>(resolve => { const subscription = model.onDidChange(() => { subscription.dispose(); resolve(); }); });
	mode = 'bypassPermissions'; changed.fire(); await updated;
	assert.equal(model.inputState.approvalMode, 'bypassPermissions');
	model.selectApprovalMode('manual');
	const overridden = new Promise<void>(resolve => { const subscription = model.onDidChange(() => { subscription.dispose(); resolve(); }); });
	mode = 'auto'; changed.fire(); await overridden;
	assert.equal(model.inputState.approvalMode, 'manual');
});


test('Chat context usage refresh ignores an estimate from an older connection', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const activeSession = session('session-1', 'thread-1');
		const fake = fakeApi({ sessions: [activeSession], thread: () => thread('First reply') });
		const sample = await fake.api.thread.readContext({ sessionId: 'session-1', threadId: 'thread-1' });
		const oldRead = new DeferredPromise<typeof sample>();
		const currentRead = new DeferredPromise<typeof sample>();
		let reads = 0;
		using chat = createChatService({ ...fake.api, thread: { ...fake.api.thread, readContext: () => (++reads === 1 ? oldRead : currentRead).p } });
		using sessions = new SessionsManagementService(fake.api);
		using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
		await model.initialize();
		const contextUsage = () => model.inputState.contextUsage;
		mock.timers.tick(100);
		assert.equal(reads, 1);
		assert.equal(contextUsage(), undefined);

		const rebound = new DeferredPromise<void>();
		using bindingListener = Event.once(model.onDidFinishHistoryBinding)(() => void rebound.complete(undefined));
		fake.emitReady();
		await rebound.p;
		mock.timers.tick(100);
		assert.equal(reads, 2);
		await currentRead.complete({ ...sample, context: { ...sample.context, estimatedTokens: 400 } });
		await setImmediate();
		assert.deepEqual(contextUsage(), {
			estimatedTokens: 400, contextWindow: 1000, autoCompactAt: 800,
			model: { provider: 'test', model: 'test-model' }, latestRequestTokens: 180,
			categories: [{ category: 'conversation', tokens: 200 }],
		});
		await oldRead.complete({ ...sample, context: { ...sample.context, estimatedTokens: 100 } });
		await setImmediate();
		assert.equal(contextUsage()?.estimatedTokens, 400);
	} finally {
		mock.timers.reset();
	}
});

for (const locale of ['en', 'zh-CN']) for (const kind of ['Code', 'Cowork'] as const) test(`${kind} goal banner localizes every status and retains raw objectives in ${locale}`, async () => {
	initializeTestLocalization(locale);
	try {
		const activeSession = session('session-1', 'thread-1');
		const fake = fakeApi({ sessions: [activeSession] });
		using chat = createChatService(fake.api);
		using sessions = new SessionsManagementService(fake.api);
		using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
		await model.initialize();
		using contextView = new BrowserContextViewService(document.body);
		const services = createInputServices(contextView, chat);
		const createInput = (container: HTMLElement, delegate: ChatInputDelegate) => services.createInstance(ChatInputPart, container, delegate, { _serviceBrand: undefined } as IContextMenuService, contextView, unavailableAccessibleViewService, notifications, ChatInputEditors, [], { agentPicker: 'visible' as const, modelPickerPosition: 'leading' as const });
		using widget = kind === 'Code'
			? new ChatWidget(document.body, 'goal-banner', model, () => { }, { _serviceBrand: undefined } as IContextMenuService, contextView, services.get(ICommandService), unavailableAccessibleViewService, notifications, undefined, undefined, undefined, createInput, undefined, services, testDialogService(), services.get(IQuickInputService), services.get(IChatWidgetService), services.get(IContextKeyService), services.get(IVoiceModeOnboardingService), services.get(IConfigurationService))
			: services.createInstance(NativeChatWidget, document.body, 'goal-banner', model, () => { }, createInput);
		widget.setVisible(true);
		const banner = widget.domNode.querySelector<HTMLDivElement>('.ash-chat-goal-banner')!;
		assert.ok(banner);
		assert.equal(banner.hidden, true);
		const labels: Readonly<Record<ThreadGoal['status'], readonly [string, string]>> = {
			active: ['Active', '进行中'], paused: ['Paused', '已暂停'], blocked: ['Blocked', '受阻'],
			usageLimited: ['Usage limit reached', '已达用量上限'], budgetLimited: ['Budget limit reached', '已达预算上限'], complete: ['Complete', '已完成'],
		};
		const objective = 'Keep 中文 & <code>literal</code>\n  spacing  ';
		for (const status of Object.keys(labels) as ThreadGoal['status'][]) {
			for (const tokenBudget of [undefined, null, 0, 30_000]) {
				const goal: ThreadGoal = { threadId: 'thread-1', goalId: 'goal', objective, status, tokensUsed: 1234, tokenBudget };
				fake.emit({ method: 'thread/goal/updated', params: { threadId: 'thread-1', goal } });
				const usage = tokenBudget === undefined || tokenBudget === null ? '1,234' : tokenBudget === 0 ? '1,234/0' : '1,234/30,000';
				assert.equal(banner.hidden, false);
				assert.equal(banner.textContent, locale === 'en'
					? `Goal · ${labels[status][0]} · ${usage} tokens · ${objective}`
					: `目标 · ${labels[status][1]} · ${usage} 个 token · ${objective}`);
				assert.equal(banner.querySelector('code'), null, 'the user objective remains text');
			}
		}
		fake.emit({ method: 'thread/goal/cleared', params: { threadId: 'thread-1' } });
		assert.equal(banner.hidden, true);
		assert.equal(banner.textContent, '');
	} finally { resetNlsResolver(); }
});

for (const kind of ['Code', 'Cowork'] as const) test(`${kind} widget submits inline snapshots in text order despite reversed reads`, async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession] });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	using contextView = new BrowserContextViewService(document.body);
	const services = createInputServices(contextView, chat);
	const createInput = (container: HTMLElement, delegate: ChatInputDelegate) => services.createInstance(ChatInputPart, container, delegate, { _serviceBrand: undefined } as IContextMenuService, contextView, unavailableAccessibleViewService, notifications, ChatInputEditors, [], { agentPicker: 'visible' as const, modelPickerPosition: 'leading' as const });
	using widget = kind === 'Code'
		? new ChatWidget(document.body, 'ordered-snapshots', model, () => { }, { _serviceBrand: undefined } as IContextMenuService, contextView, services.get(ICommandService), unavailableAccessibleViewService, notifications, undefined, undefined, undefined, createInput, undefined, services, testDialogService(), services.get(IQuickInputService), services.get(IChatWidgetService), services.get(IContextKeyService), services.get(IVoiceModeOnboardingService), services.get(IConfigurationService))
		: services.createInstance(NativeChatWidget, document.body, 'ordered-snapshots', model, () => { }, createInput);
	widget.setVisible(true);
	const first = new DeferredPromise<{ name: string; content: string; }>();
	const second = new DeferredPromise<{ name: string; content: string; }>();
	widget.appendToDraft(' \nBefore🙂 ');
	widget.addContext({ id: 'first', kind: 'file', name: 'same.txt', resolve: () => first.p });
	widget.appendToDraft('Between ');
	widget.addContext({ id: 'second', kind: 'file', name: 'same.txt', resolve: () => second.p });
	widget.appendToDraft('Done  \n');
	const sending = widget.acceptInput();
	await second.complete({ name: 'same.txt', content: 'Second captured version' });
	assert.equal(fake.turnStartRequests.length, 0);
	await first.complete({ name: 'same.txt', content: 'First captured version' });
	await sending;
	assert.deepEqual(fake.turnStartRequests[0]?.input, [
		{ type: 'text', text: ' \nBefore🙂 ' },
		{ type: 'context', name: 'same.txt', content: 'First captured version' },
		{ type: 'text', text: ' \n\nBetween ' },
		{ type: 'context', name: 'same.txt', content: 'Second captured version' },
		{ type: 'text', text: ' \n\nDone  \n' },
	]);
});

test('Chat footer permission changes use the current model and confirm full access', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	using contextView = new BrowserContextViewService(document.body);
	const services = createInputServices(contextView, chat);
	let confirmed = false;
	let confirmations = 0;
	const dialogs = { ...testDialogService(), confirm: async () => { confirmations++; return { confirmed }; } };
	const delegates: ChatInputDelegate[] = [];
	using widget = new ChatWidget(document.body, 'footer-permissions', model, () => { },
		{ _serviceBrand: undefined } as IContextMenuService, contextView, services.get(ICommandService), unavailableAccessibleViewService, notifications,
		undefined, undefined, undefined, (container, delegate) => {
			delegates.push(delegate);
			return services.createInstance(ChatInputPart, container, delegate, { _serviceBrand: undefined } as IContextMenuService, contextView, unavailableAccessibleViewService, notifications, ChatInputEditors, [], { agentPicker: 'visible', modelPickerPosition: 'leading' });
		}, undefined, services, dialogs, services.get(IQuickInputService), services.get(IChatWidgetService), services.get(IContextKeyService), services.get(IVoiceModeOnboardingService), services.get(IConfigurationService));
	const delegate = delegates[0]!;
	assert.ok(delegate.selectApprovalMode);
	await delegate.selectApprovalMode('auto');
	assert.equal(model.inputState.approvalMode, 'auto');
	assert.equal(confirmations, 0);
	await delegate.selectApprovalMode('bypassPermissions');
	assert.equal(model.inputState.approvalMode, 'auto');
	assert.equal(confirmations, 1);
	confirmed = true;
	await delegate.selectApprovalMode('bypassPermissions');
	assert.equal(model.inputState.approvalMode, 'bypassPermissions');
	assert.equal(confirmations, 2);
});
function agentModelCatalog(models: ModelListResult['models']) {
	return createAppServerAgentModelsService({
		async request(): Promise<ModelListResult> {
			return {
				models: models.map(entry => ({
					...entry, source: { provider_id: entry.model.provider, connection_id: entry.model.provider, metadata: 'providerLive', ...entry.source },
				}))
			};
		},
	} as unknown as AppServerProtocolClient).listModels();
}


async function chooseConversation(pane: InstanceType<typeof SessionChatViewPane>, dom: JSDOM, index: number): Promise<void> {
	chatTitleContent(pane).querySelector<HTMLButtonElement>('.ash-chat-view-title-button')!.click();
	await nextTask();
	const input = dom.window.document.querySelector<HTMLInputElement>('.ash-quick-pick-input input')!;
	assert.ok(input);
	for (let step = 0; step < index; step++) input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
	input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
	await nextTask();
}


test('ChatWidgetModel connects agentHost tool transcript updates to a retained call and interrupted Turn', async () => {
	const activeSession = session('session-1', 'thread-1');
	const original = { ...thread('initial'), sequence: 1 };
	let currentThread: Thread = { ...original, turns: [{ ...original.turns[0], status: 'running', items: [{ type: 'toolCall', itemId: 'call', turnId: 'turn-1', toolCallId: 'tool', name: 'shell', argumentsJson: '{}' }] }] };
	const fake = fakeApi({ sessions: [activeSession], thread: () => currentThread });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const callId = model.items[0].id;
	assert.equal(model.items[0].toolInvocation?.call.name, 'shell');
	assert.equal(model.items[0].toolInvocation?.stopped, false);
	fake.emit({ method: 'session/thread/transcript/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 1, revision: 2, changes: [{ type: 'upsert', entry: { type: 'toolOutput', entryId: 'output', turnId: 'turn-1', toolCallId: 'tool', stream: 'stdout', text: 'streaming' } }] } });
	assert.equal(model.items.length, 1);
	assert.equal(model.items[0].id, callId);
	assert.equal(model.items[0].toolInvocation?.output[0].text, 'streaming');
	currentThread = { ...currentThread, turns: currentThread.turns.map(turn => ({ ...turn, status: 'interrupted' })) };
	fake.emitReady();
	await waitFor(() => model.items[0]?.toolInvocation?.stopped === true);
	assert.equal(model.items[0].toolInvocation?.result, undefined);
	assert.equal(model.items[0].transient, false);
});


test('Chat model selection and pending input stay scoped to the originating Thread', async () => {
	const entry = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First' };
	const activeSession = session('session-1', 'thread-1');
	let currentThread = thread();
	const fake = fakeApi({ sessions: [activeSession], models: [entry], thread: () => currentThread });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const selecting = model.selectModel(entry.model);
	const sending = model.send('Keep this message in its original Thread');
	const canceledSend = assert.rejects(sending, error => isCancellationError(error));
	assert.deepEqual(model.selectedModel, entry.model);
	currentThread = { ...currentThread, threadId: 'thread-2' };
	await model.selectThread({ session: session('session-1', 'thread-2'), threadId: 'thread-2' });
	await Promise.all([selecting, canceledSend]);
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(model.threadId, 'thread-2');
	assert.equal(model.selectedModel, undefined);
});

test('Chat sends a newly selected effort independently of backend defaults', async () => {
	const entry = { model: { provider: 'openai', model: 'gpt-6.1-sol' }, displayName: 'First', supportedReasoningEfforts: [{ effort: 'high' as const }] };
	const fake = fakeApi({ models: [entry], createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }) });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await model.initialize();
	const defaults = await fake.api.model.readDefaults();
	await model.selectModel(entry.model);
	const selecting = model.selectReasoningEffort('high');
	const sending = model.send('Use selected effort');
	await Promise.all([selecting, sending]);
	assert.equal(fake.turnStartRequests.at(-1)?.reasoningEffort, 'high');
	assert.deepEqual(await fake.api.model.readDefaults(), defaults);
});

test('Queued chat Turns delegate omitted approvals to the backend and preserve explicit choices', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	const options = { sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'Queue' as const };
	await chat.queueTurn(options);
	assert.equal(fake.queuedRequests[0]?.approvalMode, undefined);
	await chat.queueTurn({ ...options, approvalMode: 'manual' });
	assert.equal(fake.queuedRequests[1]?.approvalMode, 'manual');
	assert.equal(fake.queuedRequests.length, 2);
});


test('New chat Turns let the backend inherit permission when the default read fails', async () => {
	const fake = fakeApi({ createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }) });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions,
		{ _serviceBrand: undefined, onDidChange: Event.None, read: async () => { throw new Error('temporarily unavailable'); }, configure: async () => { } });
	await model.initialize();
	await model.send('Inherit server permissions');
	assert.equal(fake.turnStartRequests.at(-1)?.approvalMode, undefined);
});


test('A late enqueue receipt cannot emit a submission after a same-generation crash', async () => {
	const fake = fakeApi();
	using connection = new Emitter<AppServerConnectionState>();
	const pending = new DeferredPromise<void>();
	using chat = createChatService({
		...fake.api,
		appServer: { ...fake.api.appServer, onConnectionState: listener => connection.event(listener) },
		turn: { ...fake.api.turn, enqueue: async params => { const accepted = await fake.api.turn.enqueue(params); await pending.p; return accepted; } },
	});
	let submitted = false;
	using submission = chat.onDidSubmitRequest(() => { submitted = true; });
	const queuing = chat.queueTurn({ sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'Queue' });
	const rejected = assert.rejects(queuing, error => isCancellationError(error));
	connection.fire('crashed');
	await pending.complete();
	await rejected;
	assert.equal(fake.queuedRequests.length, 1);
	assert.equal(submitted, false);
});


test('An unavailable model leaves backend defaults and Auto intact with the generated Chinese catalog', async () => {
	initializeTestLocalization('zh-CN');
	try {
		const fake = fakeApi();
		using chat = createChatService(fake.api);
		using sessions = new SessionsManagementService(fake.api);
		using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
		await model.initialize();
		const before = await fake.api.model.readDefaults();
		await assert.rejects(model.selectModel({ provider: 'missing', model: 'retired' }), { message: '所选模型不可用' });
		assert.deepEqual(await fake.api.model.readDefaults(), before);
		assert.equal(model.isAutomaticModel, true);
	} finally { resetNlsResolver(); }
});


function navigationThreadSnapshot(threadId: string): import('../../../platform/agentHost/common/agent.js').ThreadRead {
	return {
		thread: { advisor: { type: 'default' }, agentId: 'agent-1', origin: { type: 'root' }, sessionId: 'session-1', threadId, title: 'Navigation fixture', status: 'active', sequence: 1, usage: emptyUsage(), turns: [] },
		transcript: { sessionId: 'session-1', threadId, durableSequence: 1, revision: 1, entries: [] },
	};
}


function runningNavigationSnapshot() {
	const running = navigationThreadSnapshot('thread-1');
	return {
		...running, thread: {
			...running.thread, turns: [{
				turnId: 'turn-1', status: 'running' as const, execution: 'agent' as const, kind: 'coding' as const, toolMode: 'direct' as const,
				approvalMode: 'manual' as const, usage: emptyUsage(), items: [],
			}]
		}, transcript: {
			...running.transcript, entries: [{
				type: 'item' as const, entryId: 'entry-1', turnId: 'turn-1', transient: false,
				item: { type: 'agentMessage' as const, itemId: 'item-1', turnId: 'turn-1', text: 'Still working' },
			}]
		}, updates: []
	};
}

class TestChatAuxiliaryWindow extends Disposable implements IAuxiliaryWindow {
	readonly dom = new JSDOM('<!doctype html><body><main></main></body>');
	readonly window = this.dom.window as unknown as Window;
	readonly container = this.dom.window.document.querySelector('main')!;
	readonly onWillLayout = Event.None;
	readonly onDidLayout = Event.None;
	readonly onBeforeUnload = Event.None;
	private readonly closed = this._register(new Emitter<void>());
	readonly onDidClose = this.closed.event;
	readonly whenStylesHaveLoaded = Promise.resolve();
	async focus(): Promise<void> { this.window.focus(); }
	focusCount = 0;
	private closing = false;
	private readonly closeDocument = this.dom.window.close.bind(this.dom.window);
	constructor(readonly id: number) {
		super();
		this.dom.window.focus = () => { this.focusCount++; };
		this.dom.window.close = () => this.dispose();
	}
	layout(): void { }
	createState() { return { width: 900, height: 760, left: 0, top: 0, featureWidthOffset: 0, featureHeightOffset: 0 }; }
	override dispose(): void {
		if (this.closing) return;
		this.closing = true;
		this.closed.fire();
		super.dispose();
		this.closeDocument();
	}
}

class TestChatAuxiliaryWindows extends Disposable implements IAuxiliaryWindowService {
	declare readonly _serviceBrand: undefined;
	readonly onDidOpenWindow = Event.None;
	readonly windows: TestChatAuxiliaryWindow[] = [];
	opening: Promise<void> | undefined;
	openCount = 0;
	async open(): Promise<IAuxiliaryWindow> {
		this.openCount++;
		await this.opening;
		const window = this._register(new TestChatAuxiliaryWindow(this.windows.length + 805));
		this.windows.push(window);
		return window;
	}
	getWindow(id: number) { return this.windows.find(window => window.id === id); }
}

async function createNavigationInputPane(configurationSource = '{}', configurationFiles?: IFileService, threadApi: Partial<IAgentThreadService> = {}, restoredStorage?: InstanceType<typeof BrowserStorageService>, initialization?: Promise<void>, editorGroups?: IEditorGroupsService) {
	const resources = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body></body>');
	// Detached chats return to the main document during auxiliary window disposal.
	resources.add(toDisposable(() => dom.window.close()));
	dom.window.focus = () => { };
	const auxiliaryWindows = new TestChatAuxiliaryWindows();
	const contextView = resources.add(new BrowserContextViewService(dom.window.document.body));
	const activeSession: ISession = copySession(session('session-1', 'thread-1', 'Navigation fixture'), {
		chats: [
			{ threadId: 'thread-1', origin: { type: 'root' }, status: 'active' },
			{
				threadId: 'thread-2',
				origin: {
					type: 'fork',
					parentThreadId: 'thread-1',
					parentSequence: 1
				},
				status: 'active'
			},
		],
	});
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	const api: IWorkbenchHost = {
		...fake.api,
		thread: {
			...fake.api.thread,
			read: async ({ threadId }) => navigationThreadSnapshot(threadId),
			subscribe: async ({ threadId }) => ({ ...navigationThreadSnapshot(threadId), updates: [] }),
			...threadApi,
		},
	};
	const sessions = resources.add(new SessionsManagementService(api));
	if (initialization) sessions.initialize = () => initialization;
	const contextKeys = resources.add(new ContextKeyService());
	const descriptors = resources.add(new TestViewDescriptorService({ registry: ViewsRegistry }, contextKeys));
	const commandServices = resources.add(new InstantiationService());
	commandServices.registerInstance(IViewDescriptorService, descriptors);
	commandServices.registerInstance(IPaneCompositePartService, testChatPartService);
	commandServices.registerInstance(IContextKeyService, contextKeys);
	const configuration = resources.add(new WorkbenchConfigurationService({ source: configurationSource }));
	commandServices.registerInstance(IConfigurationService, configuration);
	const commands = resources.add(new CommandService(commandServices));
	const menu = new MenuService(commands, contextKeys);
	const contextMenus = { showContextMenu: () => { }, hideContextMenu: () => { } } as unknown as IContextMenuService;
	const chat = resources.add(createChatService(api, configuration));
	const inputServices = createInputServices(contextView, chat, menu, contextMenus);
	// The editor parent has a separate default configuration. Bind layout to this window.
	inputServices.registerSingleton(IChatLayoutService, () => inputServices.createInstance(ChatLayoutService));
	const storage = restoredStorage ?? inputResources.add(createTestStorage());
	const layout = testLayoutService();
	commandServices.registerInstance(IWorkbenchLayoutService, layout);
	const viewServices = resources.add(inputServices.createChild());
	viewServices.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	viewServices.registerInstance(IChatService, chat);
	commandServices.registerInstance(IChatService, chat);
	viewServices.registerInstance(ISessionsManagementService, sessions);
	registerTestChatHistory(viewServices);
	viewServices.registerInstance(ICommandService, commands);
	viewServices.registerInstance(IWorkbenchLayoutService, layout);
	viewServices.registerInstance(IFileService, configurationFiles ?? configuration.fileService);
	viewServices.registerInstance(IConfigurationService, configuration);
	viewServices.registerInstance(IStorageService, storage);
	viewServices.registerInstance(ILifecycleService, testLifecycle);
	viewServices.registerInstance(ISessionGroupsService, { getGroups: () => [], onDidChange: Event.None } as unknown as ISessionGroupsService);
	registerTestChatWindowService(viewServices, dom.window.document.body, auxiliaryWindows);
	viewServices.registerInstance(IContextKeyService, contextKeys);
	if (editorGroups) viewServices.registerInstance(IEditorGroupsService, editorGroups);
	const descriptor = ViewsRegistry.getViews(CHAT_VIEW_CONTAINER_ID).find(view => view.id === CHAT_VIEW_ID)!.ctorDescriptor;
	const mount = registerTestChatViewHost(resources, viewServices, layout, () => commandServices.get(IEditorGroupsService).activeGroup.focus());
	const pane = viewServices.createInstance(descriptor.ctor, ...descriptor.staticArguments, dom.window.document.body, { id: CHAT_VIEW_ID, title: 'Chat' });
	assert.ok(pane instanceof SessionChatViewPane);
	mount(pane);
	resources.add(pane);
	resources.add(auxiliaryWindows);
	inputServices.registerInstance(IViewsService, {
		getViewWithId: () => pane,
		openView: async () => { throw new Error('Attaching to an existing Chat must not reveal the sidebar'); },
	} as unknown as IViewsService);
	commandServices.registerInstance(IAgentsChatPartService, viewServices.get(IAgentsChatPartService));
	commandServices.registerInstance(IEditorWindowSessionsPresenterService, viewServices.get(IEditorWindowSessionsPresenterService));
	commandServices.registerInstance(ICommandService, commands);
	commandServices.registerInstance(IViewsService, { openView: async () => pane, getViewWithId: () => pane } as unknown as IViewsService);
	dom.window.document.body.append(pane.element);
	if (!initialization) await sessions.initialize();
	await nextTask();
	const chatPane = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat')!;
	const input = chatPane.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!;
	assert.ok(input);
	return { resources, dom, fake, pane, sessions, chatPane, input, configuration, commands, inputServices, storage, layout, commandServices, contextMenus, auxiliaryWindows, chatWindows: viewServices.get(IChatWindowService), hosts: viewServices.get(ISessionHostService), get editorParts() { return viewServices.get(IEditorPartsService); } };
}

test('Chat keeps its single editor group across display modes and restores its tab order', async () => {
	using storage = createTestStorage();
	const f = await createNavigationInputPane('{"workbench.editor.showTabs":"none"}', undefined, {}, storage);
	using lifetime = f.resources;
	const part = f.pane.chatEditorPart;
	const group = part.activeGroup;
	const first = group.activeInput!;
	f.sessions.createNewSession();
	await waitFor(() => group.inputs.length === 2);
	const second = group.activeInput!;
	await group.moveEditorTo(second, group, 0);
	const title = chatTitleContent(f.pane);
	assert.equal(title.querySelectorAll('[role=tab]').length, 2);
	await f.configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
	assert.equal(group.tabsHosted, false);
	assert.equal(title.querySelector('[role=tablist]'), null);
	assert.equal(part.activeInput, second);
	assert.equal(group.domNode.contains(f.input), true);
	await f.configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.Tabs);
	assert.equal(f.pane.chatEditorPart.activeGroup, group);
	assert.equal(group.tabsHosted, true);
	assert.equal(title.querySelectorAll('[role=tab]').length, 2);
	assert.deepEqual(group.inputs, [second, first]);
	const order = group.inputs.map(input => input.resource.toString());
	await storage.flush();
	f.resources.dispose();

	const restored = await createNavigationInputPane('{}', undefined, {}, storage);
	using restoredLifetime = restored.resources;
	const current = restored.pane.chatEditorPart;
	await waitFor(() => current.activeGroup.inputs.length === 2);
	assert.equal(current.count, 1);
	assert.deepEqual(current.activeGroup.inputs.map(input => input.resource.toString()), order);
	assert.equal(current.activeInput, current.activeGroup.inputs[0]);
});

test('Chat groups split independently of files and restore nested groups with the original drafts', async () => {
	using storage = createTestStorage();
	const f = await createNavigationInputPane('{}', undefined, {}, storage);
	using lifetime = f.resources;
	const service = f.commandServices.get(IAgentsChatPartService);
	const main = f.editorParts.mainPart;
	const first = f.chatPane;
	const part = service.editorPart!;
	assert.equal(part.count, 1);
	assert.equal(part.activeGroup.domNode.contains(first), true);
	assert.equal(part.activeGroup.tabsHosted, true);
	typeChatText(f.dom.window, f.input, 'First conversation');
	await f.pane.captureActiveDraft();
	await f.commands.executeCommand('workbench.action.agentsView.splitChatRight');
	assert.equal(service.editorPart, part);
	assert.notEqual(part, main);
	assert.equal(part.count, 2);
	assert.equal(main.count, 1);
	assert.equal(main.activeInput, undefined);
	assert.equal(part.groups[0]!.domNode.contains(first), true);
	assert.equal(first.hidden, false);
	const second = f.sessions.activeUntitledSession!;
	const input = part.activeGroup.domNode.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!;
	typeChatText(f.dom.window, input, 'Second conversation');
	await f.pane.captureActiveDraft();
	await f.commands.executeCommand('workbench.action.agentsView.splitChatDown');
	assert.equal(part.count, 3);
	assert.equal(part.groups.every(group => group.inputs.length === 1), true);
	assert.equal(main.count, 1);
	const third = f.sessions.activeUntitledSession!;
	first.querySelector<HTMLTextAreaElement>('textarea')!.focus();
	assert.equal(service.activeChat.get()?.chat.threadId, 'thread-1');
	f.sessions.selectUntitledSession(third.untitledSessionId);
	await nextTask();
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	assert.equal(saved.groups.groups.length, 3);
	assert.ok(saved.groups.layout.root.data.some((node: { type: string; }) => node.type === 'branch'));
	f.resources.dispose();
	const restored = await createNavigationInputPane('{}', undefined, {}, storage);
	using restoredLifetime = restored.resources;
	const restoredPart = restored.commandServices.get(IAgentsChatPartService).editorPart!;
	await waitFor(() => restoredPart.groups.filter(group => group.activeInput).length === 3);
	assert.equal(restored.editorParts.mainPart.count, 1);
	assert.equal(restored.sessions.activeUntitledSession?.untitledSessionId, third.untitledSessionId);
	assert.equal(restoredPart.activeInput?.resource.toString(), sessionResource('draft', third.untitledSessionId).toString());
	assert.equal(restoredPart.groups[1]!.activeInput?.resource.toString(), sessionResource('draft', second.untitledSessionId).toString());
	assert.equal(restoredPart.groups[1]!.domNode.querySelector<HTMLTextAreaElement>('textarea')?.value, 'Second conversation');
	await restoredPart.activeGroup.closeEditor(restoredPart.activeInput!);
	await nextTask();
	assert.equal(restoredPart.count, 2);
	assert.equal(restoredPart.groups.flatMap(group => group.inputs).length, 2);
	await restoredPart.activeGroup.closeEditor(restoredPart.activeInput!);
	await nextTask();
	assert.equal(restored.pane.chatEditorPart, restoredPart);
	assert.equal(restoredPart.count, 1);
	assert.equal(restoredPart.activeGroup.tabsHosted, true);
	assert.equal(restored.editorParts.parts.length, 2);
	assert.equal(restored.pane.element.querySelectorAll('.ash-chat-pane-host .ash-chat').length, 1);
});

test('Chat keeps a single editor group when a saved split references a missing conversation', async () => {
	using storage = createTestStorage();
	const f = await createNavigationInputPane('{}', undefined, {}, storage);
	using lifetime = f.resources;
	await f.commands.executeCommand('workbench.action.agentsView.splitChatRight');
	const draftId = f.sessions.activeUntitledSession!.untitledSessionId;
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	f.resources.dispose();
	saved.groups.groups[0].editors[0].input.value = 'session:missing';
	storage.store('chat.viewState', JSON.stringify(saved), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const restored = await createNavigationInputPane('{}', undefined, {}, storage);
	using restoredLifetime = restored.resources;
	await waitFor(() => restored.pane.chatEditorPart.activeGroup.inputs.length === 2);
	assert.equal(restored.sessions.activeUntitledSession?.untitledSessionId, draftId);
	assert.equal(restored.pane.chatTabs.length, 2);
	assert.equal(restored.editorParts.parts.length, 2);
	assert.equal(JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!).groups.groups.length, 1);
});

test('Chat group commands target the clicked group and preserve the widget across group moves', async () => {
	const f = await createNavigationInputPane();
	using lifetime = f.resources;
	await f.commands.executeCommand('workbench.action.agentsView.splitChatRight');
	const part = f.pane.chatEditorPart;
	const [left, right] = part.groups;
	const welcome = f.pane.createEmbeddedChat(f.dom.window.document.body, 'welcome');
	welcome.dispose();
	await nextTask();
	assert.equal(f.pane.chatTabs.length, 2);
	assert.deepEqual(part.groups.map(group => group.inputs.length), [1, 1]);
	const original = right!.activeInput!;
	const widget = right!.domNode.querySelector('.ash-chat')!;
	await f.commands.executeCommand('workbench.action.agentsView.splitChatDown', { groupId: left!.id });
	const below = part.activeGroup;
	assert.equal(part.count, 3);
	assert.equal(right!.activeInput, original);
	assert.ok(part.groups.indexOf(below) < part.groups.indexOf(right!));
	await right!.moveEditorTo(original, below, 0);
	await nextTask();
	assert.equal(part.count, 2);
	assert.equal(below.activeInput, original);
	assert.ok(below.domNode.contains(widget));
	assert.equal(below.inputs.length, 2);
	await f.commands.executeCommand('workbench.action.agentsView.closeChat');
	await nextTask();
	assert.equal(part.count, 2);
	assert.equal(part.activeGroup, below);
	assert.equal(below.inputs.length, 1);
	assert.equal(f.editorParts.mainPart.activeInput, undefined);
});

test('Chat area commands close only their own tabs and retain the last draft on hide', async () => {
	const { resources, dom, layout, commandServices, commands, sessions, chatWindows, pane } = await createNavigationInputPane();
	using lifetime = resources;
	layout.hasFocus = () => false;
	const part = commandServices.get(IAgentsChatPartService);
	const original = sessionResource('thread', 'session-1', 'thread-1');
	assert.equal(part.activeChat.get()?.chat.threadId, 'thread-1');
	assert.equal(part.isShowing(original), true);
	assert.equal(part.isShowing(part.activeChat.get()!.chat.resource), true);
	await commands.executeCommand('workbench.action.agentsView.newSession');
	const draft = sessions.activeUntitledSession!;
	assert.equal(part.activeChat.get(), undefined);
	assert.equal(part.hasComposer(), true);
	const popup = await chatWindows.open(original);
	assert.ok(popup);
	assert.equal(part.isShowing(original), false);
	await commands.executeCommand('workbench.action.agentsView.newSession');
	await commands.executeCommand('workbench.action.agentsView.closeChat', sessionResource('draft', draft.untitledSessionId));
	assert.equal(part.isShowing(sessionResource('draft', draft.untitledSessionId)), false);
	assert.equal(part.hasComposer(), true);
	const input = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
	typeChatText(dom.window, input, 'Keep the draft in the Chat area');
	await commands.executeCommand('workbench.action.agentsView.closeAllChats');
	assert.equal(layout.isPartVisible('chat'), false);
	assert.equal(chatWindows.windows.get().length, 1);
	await part.show();
	assert.equal(layout.isPartVisible('chat'), true);
	assert.equal(input.value, 'Keep the draft in the Chat area');
	popup.close();
	assert.equal(part.isShowing(original), true);
	const active = part.activeChat.get()!;
	await commands.executeCommand('workbench.action.agentsView.closeChat', active.session, active.chat);
	assert.equal(part.isShowing(original), false);
	assert.equal(part.hasComposer(), true);
	pane.dispose();
	assert.equal(part.hasComposer(), false);
	assert.equal(part.activeChat.get(), undefined);
});

test('editor window commands follow the selected Chat tab independently of a detached chat', async () => {
	const { resources, dom, pane, sessions, hosts, chatWindows, commandServices, input } = await createNavigationInputPane();
	using lifetime = resources;
	using registration = registerWindow(dom.window as unknown as Window, 804);
	commandServices.registerInstance(ISessionsManagementService, sessions);
	commandServices.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	registerTestEditorWindowNavigation(commandServices, hosts);
	const navigation = commandServices.get(IChatSessionNavigationService);
	const main = hosts.getHostOfWindow(804)!;
	assert.equal(main.kind, 'mainWindow');
	assert.equal(main.chat.get()?.threadId, 'thread-1');
	sessions.selectThread('session-1', 'thread-2');
	assert.equal(main.chat.get()?.threadId, 'thread-2');
	assert.deepEqual(navigation.getActiveConversation(), { sessionId: 'session-1', threadId: 'thread-2' });
	const draft = sessions.createNewSession();
	assert.equal(main.content.get().kind, 'newSession');
	assert.equal(main.session.get()?.sessionId, draft.sessionId);
	assert.equal(navigation.getActiveConversation(), undefined);

	const popup = await chatWindows.open(sessionResource('thread', 'session-1', 'thread-2'));
	assert.ok(popup);
	const detached = hosts.getHostOfWindow(popup.windowId)!;
	assert.equal(detached.kind, 'chatWindow');
	assert.equal(detached.chat.get()?.threadId, 'thread-2');
	assert.equal(hosts.getHostOfWindow(804), main);
	assert.equal(main.session.get()?.sessionId, draft.sessionId);
	input.focus();
	assert.equal(hosts.getFocusedHost()?.kind, 'editor');
	assert.deepEqual(navigation.getActiveConversation(), { sessionId: 'session-1', threadId: 'thread-2' });
	input.blur();
	sessions.selectThread('session-1', 'thread-2');
	assert.equal(main.content.get().kind, 'empty');
	assert.equal(navigation.getActiveConversation(), undefined);
	popup.close();
	assert.equal(hosts.getHostOfWindow(popup.windowId), undefined);
	assert.equal(main.chat.get()?.threadId, 'thread-2');
	pane.dispose();
	assert.equal(hosts.hosts.get().length, 0);
	assert.equal(main.content.get().kind, 'empty');
});

test('a detached draft that cannot open is released without archiving its source', async () => {
	const { resources, chatWindows, sessions, fake } = await createNavigationInputPane();
	using lifetime = resources;
	const source = sessionResource('thread', 'session-1', 'thread-1');
	const popup = await chatWindows.open(source);
	assert.ok(popup);
	const before = sessions.untitledSessions.map(session => session.untitledSessionId);
	const controller = new AbortController();
	const pending = chatWindows.openNewChat(popup, controller.signal);
	controller.abort();
	assert.equal(await pending, undefined);
	const open = chatWindows.open;
	try {
		chatWindows.open = async () => { throw new Error('Cannot mount'); };
		await assert.rejects(chatWindows.openNewChat(popup), /Cannot mount/);
		chatWindows.open = async () => undefined;
		assert.equal(await chatWindows.openNewChat(popup), undefined);
	} finally {
		chatWindows.open = open;
	}
	assert.deepEqual(sessions.untitledSessions.map(session => session.untitledSessionId), before);
	assert.deepEqual(popup.chats.get().map(chat => chat.toString()), [source.toString()]);
	assert.deepEqual(fake.archiveRequests, []);
});

async function createDetachedClearPane(lifetime: DisposableStore) {
	const { resources, chatWindows, auxiliaryWindows, chatPane, inputServices, sessions, fake } = await createNavigationInputPane();
	lifetime.add(resources);
	const source = sessionResource('thread', 'session-1', 'thread-1');
	const popup = await chatWindows.open(source);
	assert.ok(popup);
	const owner = auxiliaryWindows.windows[0]!;
	lifetime.add(registerWindow(owner.window, popup.windowId));
	const services = lifetime.add(inputServices.createChild());
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(IChatWindowService, chatWindows);
	lifetime.add(services.invokeFunction(registerClearSlashCommand));
	const widgets = services.get(IChatWidgetService);
	const widget = widgets.getAllWidgets().find(candidate => candidate.domNode === chatPane);
	assert.ok(widget?.visible);
	assert.equal(widget.domNode.ownerDocument, owner.window.document);
	return { chatWindows, auxiliaryWindows, sessions, fake, source, popup, owner, widgets, widget };
}

test('the clear command keeps the replacement in the original detached chat window', async () => {
	using lifetime = new DisposableStore();
	const { chatWindows, auxiliaryWindows, sessions, fake, source, popup, owner, widget } = await createDetachedClearPane(lifetime);
	const archive = sessions.archiveChat;
	sessions.archiveChat = async () => { throw new Error('Offline'); };
	await assert.rejects(widget.acceptInput('/clear'), /Offline/);
	sessions.archiveChat = archive;
	assert.equal(popup.chat.get()?.toString(), source.toString());
	assert.equal(sessions.untitledSessions.length, 0);
	await waitFor(() => popup.chats.get().length === 1);
	await widget.acceptInput('/clear');
	await waitFor(() => popup.chats.get().length === 1 && popup.chat.get()?.path.startsWith('/draft/') === true);
	assert.equal(chatWindows.getWindow(popup.windowId), popup);
	assert.equal(auxiliaryWindows.openCount, 1);
	assert.ok(owner.container.querySelector('.ash-chat[data-untitled-session-id]'));
	assert.deepEqual(fake.archiveRequests.map(request => request.sessionId), ['session-1']);
	assert.deepEqual(fake.turnStartRequests, []);
});

for (const edit of ['typed text', 'a pending attachment']) {
	test(`the clear command preserves ${edit} in a detached draft when archiving fails`, async () => {
		using lifetime = new DisposableStore();
		const { sessions, popup, owner, widgets, widget } = await createDetachedClearPane(lifetime);
		const archive = new DeferredPromise<void>();
		const attachment = new DeferredPromise<void>();
		let started = false;
		sessions.archiveChat = () => { started = true; return archive.p; };
		const clearing = assert.rejects(widget.acceptInput('/clear'), /Offline/);
		await waitFor(() => started);
		const next = widgets.getAllWidgets().find(candidate => candidate.visible && candidate.untitledSessionId
			&& candidate.domNode.ownerDocument === owner.window.document);
		assert.ok(next);
		let preparing: Promise<unknown> | undefined;
		if (edit === 'typed text') {
			next.input.appendToDraft('Keep this text');
		} else {
			preparing = next.acquireContext(async () => {
				await attachment.p;
				return [{ id: 'pending', kind: 'file', name: 'pending.txt', resolve: async () => ({ name: 'pending.txt', content: 'File' }) }];
			});
		}
		await archive.error(new Error('Offline'));
		await clearing;
		await attachment.complete();
		await preparing;
		assert.equal(popup.chats.get().length, 2);
		assert.equal(sessions.untitledSessions.length, 1);
		assert.ok(next.visible);
		const captured = await next.input.captureDraft();
		if (edit === 'typed text') assert.equal(captured?.draft.text, 'Keep this text');
		else assert.equal(captured?.draft.contexts[0]?.name, 'pending.txt');
	});
}

test('the clear command bypasses sending and waits for a fresh tab in its own window', async () => {
	const { resources, dom, chatPane, inputServices, fake, sessions } = await createNavigationInputPane();
	using lifetime = resources;
	using windowRegistration = registerWindow(dom.window as unknown as Window, 804);
	using services = inputServices.createChild();
	services.registerInstance(ISessionsManagementService, sessions);
	const widget = services.get(IChatWidgetService).getAllWidgets().find(candidate => candidate.domNode === chatPane)!;
	const original = sessionResource('thread', 'session-1', 'thread-1');
	const current = observableValue('tab', original);
	const popup = { windowId: 804, chat: current };
	let status: 'blocked' | 'switched' | 'ready' = 'blocked';
	services.registerInstance(IChatWindowService, {
		getWindow: (id: number) => id === popup.windowId ? popup : undefined,
		open: async (resource: URI) => { current.set(resource, undefined); return popup; },
		openNewChat: async (owner: unknown) => {
			assert.equal(owner, popup);
			assert.deepEqual(fake.archiveRequests, []);
			if (status === 'blocked') return;
			const draft = sessionResource('draft', 'new');
			current.set(status === 'switched' ? sessionResource('draft', 'other') : draft, undefined);
			return draft;
		},
	} as unknown as IChatWindowService);
	using registration = services.invokeFunction(registerClearSlashCommand);
	await assert.rejects(widget.acceptInput('/clear with text'));
	await assert.rejects(widget.acceptInput('/clear'));
	assert.equal(fake.archiveRequests.length, 0);
	status = 'switched';
	await assert.rejects(widget.acceptInput('/clear'));
	assert.equal(current.get().toString(), sessionResource('draft', 'other').toString());
	current.set(original, undefined);
	status = 'ready';
	const archive = sessions.archiveChat;
	sessions.archiveChat = async () => { throw new Error('Offline'); };
	await assert.rejects(widget.acceptInput('/clear'), /Offline/);
	assert.equal(current.get(), original);
	sessions.archiveChat = archive;
	await widget.acceptInput('/clear');
	assert.deepEqual(fake.archiveRequests.map(request => request.sessionId), ['session-1']);
	assert.deepEqual(fake.turnStartRequests, []);
});

test('chat content width follows the projected title and body into the editor', async () => {
	const { resources, pane, configuration, dom, chatPane, inputServices } = await createNavigationInputPane();
	using lifetime = resources;
	const widget = inputServices.get(IChatWidgetService).getAllWidgets().find(candidate => candidate.domNode === chatPane);
	assert.ok(widget instanceof ChatWidget);
	const title = chatTitleContent(pane);
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const widths = () => [title, body, chatPane].map(node => node.style.getPropertyValue('--ash-chat-content-max-width'));
	assert.deepEqual(widths(), ['768px', '768px', '768px']);
	const editor = dom.window.document.createElement('div');
	dom.window.document.body.append(editor);
	const lease = pane.attachEditor(editor);
	try {
		assert.ok(editor.contains(title) && editor.contains(body));
		widget.setMaximumWidth(Number.POSITIVE_INFINITY);
		await configuration.updateValue(ChatConfiguration.MaxContentWidth, 520);
		assert.deepEqual(widths(), ['520px', '520px', '100%']);
		widget.setMaximumWidth(undefined);
		assert.deepEqual(widths(), ['520px', '520px', '520px']);
	} finally {
		lease.dispose();
	}
	await configuration.updateValue(ChatConfiguration.MaxContentWidth, 0);
	assert.deepEqual(widths(), ['100%', '100%', '100%']);
});

test('a configuration failure opens Models settings from the conversation without resending the request', async () => {
	const error = { code: 'modelConfiguration' as const, message: 'Model or provider configuration is missing or invalid', retryable: false };
	const f = await createNavigationInputPane('{}', undefined, {
		_serviceBrand: undefined,
		subscribe: async ({ threadId }) => {
			const { thread, transcript } = navigationThreadSnapshot(threadId);
			return {
				thread: { ...thread, turns: [{ turnId: 'turn', status: 'failed', execution: 'agent', kind: 'coding', approvalMode: 'manual', usage: thread.usage, items: [], error }] },
				transcript: { ...transcript, entries: [{ type: 'turnError', entryId: 'error', turnId: 'turn', error }] },
				updates: [],
			};
		},
	});
	using resources = f.resources;
	const opened: IOpenSettingsOptions[] = [];
	f.commandServices.registerInstance(IPreferencesService, {
		openSettings: async (options: IOpenSettingsOptions) => { opened.push(options); },
	} as unknown as PreferencesService);
	const settingsButton = () => [...f.chatPane.querySelectorAll<HTMLButtonElement>('.ash-chat-turn-error-action')]
		.find(button => button.textContent === 'Open model settings');
	await waitFor(() => !!settingsButton());
	settingsButton()!.click();
	await waitFor(() => opened.length > 0);
	assert.deepEqual(opened, [{ section: 'models', sectionQuery: '', focusSearch: true, jsonEditor: false }]);
	assert.equal(f.fake.turnStartRequests.length, 0);
});

test('moving Chat after attachment preparation cannot follow A-B-A navigation', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const snapshot = new DeferredPromise<{ name: string; content: string; }>();
	fixture.pane.addContext({ id: 'moving-snapshot', kind: 'file', name: 'moving.txt', resolve: () => snapshot.p });
	const moving = fixture.pane.moveToEditor();
	fixture.sessions.selectThread('session-1', 'thread-2');
	fixture.sessions.selectThread('session-1', 'thread-1');
	await snapshot.complete({ name: 'moving.txt', content: 'Selected snapshot' });
	await moving;
	assert.equal(fixture.pane.element.querySelector('.ash-chat-textarea-input'), fixture.input);
	assert.equal(fixture.fake.turnStartRequests.length, 0);
});

test('moving Chat cancels when tab navigation returns to the original retained composer', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, sessions, input, chatPane, inputServices } = fixture;
	const active = sessions.active!;
	let openedEditors = 0;
	inputServices.get(IEditorService).openEditor = async () => { openedEditors++; };
	const snapshot = new DeferredPromise<{ name: string; content: string; }>();
	pane.addContext({ id: 'tab-navigation', kind: 'file', name: 'moving.txt', resolve: () => snapshot.p });
	const moving = pane.moveToEditor();
	sessions.createNewSession();
	sessions.selectThread(active.session.sessionId, active.threadId);
	await snapshot.complete({ name: 'moving.txt', content: 'Captured before tab navigation' });
	await moving;
	assert.equal(pane.element.querySelector('.ash-chat:not([hidden])'), chatPane);
	assert.equal(chatPane.querySelector('.ash-chat-textarea-input'), input);
	assert.equal(openedEditors, 0);
	assert.equal(fixture.fake.turnStartRequests.length, 0);
});

for (const locale of ['en', 'zh-CN']) test(`Focus Agent Sessions opens the list and retains the active composer in ${locale}`, async () => {
	initializeTestLocalization(locale);
	try {
		const fixture = await createNavigationInputPane();
		using resources = fixture.resources;
		const { pane, sessions, input, dom, commands } = fixture;
		pane.setVisible(true);
		const before = sessions.active;
		typeChatText(dom.window, input, 'Keep the focus command draft');
		assert.equal(pane.focusSessions(), false);
		await commands.executeCommand('workbench.action.chat.focusAgentSessionsViewer');
		await nextTask();
		const sidebar = pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
		assert.equal(sidebar.hidden, false);
		assert.equal(dom.window.document.activeElement, sidebar.querySelector('[role=tree]'));
		assert.equal(sessions.active, before);
		const implementation = AccessibleViewRegistry.getImplementations().find(provider => provider.name === 'panelChat')!;
		const tree = sidebar.querySelector<HTMLElement>('[role=tree]')!;
		const contextKeys = fixture.commandServices.get(IContextKeyService);
		assert.equal(contextKeys.contextMatchesRules(implementation.when, tree), true);
		const help = fixture.commandServices.invokeFunction(accessor => implementation.getProvider(accessor))!;
		assert.equal(help.id, AccessibleViewProviderId.PanelChat);
		assert.equal(help.verbositySettingKey, AccessibilityVerbositySettingId.AgentSessions);
		assert.match(help.provideContent(), locale === 'en' ? /Focus Agent Sessions/u : /聚焦代理会话/u);
		input.focus();
		help.dispose();
		assert.equal(dom.window.document.activeElement, tree);
		pane.focusInput();
		assert.equal(contextKeys.contextMatchesRules(implementation.when, input), false);
		assert.equal(fixture.commandServices.invokeFunction(accessor => implementation.getProvider(accessor)), undefined);
		assert.equal(dom.window.document.activeElement, input);
		assert.equal(input.value, 'Keep the focus command draft');
		assert.equal(fixture.fake.turnStartRequests.length, 0);
	} finally { initializeTestLocalization('en'); }
});

test('late Chat initialization failure cannot freeze a new explicit selection', async () => {
	using storage = createTestStorage();
	storage.store('chat.viewState', JSON.stringify({ version: 1, drafts: [] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const pending = new DeferredPromise<void>();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage, pending.p);
	using resources = fixture.resources;
	const next = fixture.sessions.createNewSession().composer!;
	fixture.sessions.selectUntitledSession(next.untitledSessionId);
	await pending.error(new Error('Catalog unavailable'));
	await nextTask();
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	assert.deepEqual(saved.active, { kind: 'untitled', id: next.untitledSessionId });
});

test('failed stored Chat selection remains recoverable and a new selection resumes persistence', async () => {
	using storage = createTestStorage();
	const original = JSON.stringify({ version: 1, drafts: [], active: { kind: 'session', sessionId: 'missing-session', threadId: 'missing-thread' } });
	storage.store('chat.viewState', original, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	using resources = fixture.resources;
	await nextTask();
	assert.equal(storage.get('chat.viewState', StorageScope.WORKSPACE), original);
	const next = fixture.sessions.createNewSession().composer!;
	fixture.sessions.selectUntitledSession(next.untitledSessionId);
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	assert.deepEqual(saved.active, { kind: 'untitled', id: next.untitledSessionId });
});

for (const locale of ['en', 'zh-CN']) test(`Independent Chat editor tabs retain live conversations and return the same composer in ${locale}`, async () => {
	initializeTestLocalization(locale);
	const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	try {
		let subscriptions = 0;
		const snapshot = runningNavigationSnapshot();
		let editor: ChatEditor | undefined;
		const group = { inputs: [] as ChatEditorInput[], closeEditor: async () => { editor?.clearInput(); group.inputs = []; return true; } };
		const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined, subscribe: async () => { subscriptions++; return snapshot; } }, undefined, undefined,
			{ ...emptyEditorGroupsService, groups: [group] } as unknown as IEditorGroupsService);
		using resources = fixture.resources;
		const { pane, sessions, input, chatPane, dom, fake, inputServices, configuration } = fixture;
		await waitFor(() => chatPane.textContent!.includes('Still working'));
		typeChatText(dom.window, input, 'Keep the running conversation draft');
		const beforeSubscriptions = subscriptions;
		const firstTab = pane.element.querySelector<HTMLElement>('.ash-chat-view-tabs .ash-tab')!;
		assert.ok(firstTab);
		firstTab.dispatchEvent(new dom.window.MouseEvent('dragstart', { bubbles: true }));
		const dragged = transfer.getData(DraggedEditorIdentifier.prototype)?.[0];
		assert.equal(dragged?.source, pane.chatEditorPart.activeGroup);
		const editorInput = dragged?.external?.[0]?.input;
		assert.ok(editorInput instanceof ChatEditorInput);
		assert.equal(editorInput.paneId, 'session:session-1');
		let host = dom.window.document.createElement('div');
		dom.window.document.body.append(host);
		editor = resources.add(inputServices.createInstance(ChatEditor));
		editor.create(host);
		await editor.setInput(editorInput, new AbortController().signal);
		editor.setVisible(true);
		group.inputs = [editorInput];
		editor.focus();
		assert.equal(host.querySelector('textarea'), input);
		assert.equal(dom.window.document.activeElement, input);
		assert.equal(pane.element.querySelectorAll('.ash-chat-view-tabs [role=tab]').length, 0);
		sessions.createNewSession();
		await nextTask();
		const otherInput = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat-pane-host .ash-chat:not([hidden]) textarea')!;
		assert.ok(otherInput);
		typeChatText(dom.window, otherInput, 'A separate sidebar draft');
		assert.equal(host.querySelector('textarea'), input);
		assert.equal(input.value, 'Keep the running conversation draft');
		assert.match(host.textContent!, /Still working/u);
		assert.equal(subscriptions, beforeSubscriptions);
		fake.emit({
			method: 'session/thread/transcript/update', params: {
				sessionId: 'session-1', threadId: 'thread-1', durableSequence: 1, revision: 2,
				changes: [{
					type: 'upsert', entry: {
						type: 'item', entryId: 'entry-1', turnId: 'turn-1', transient: true,
						item: { type: 'agentMessage', itemId: 'item-1', turnId: 'turn-1', text: 'Still working after transfer' },
					}
				}],
			}
		});
		await waitFor(() => host.textContent!.includes('Still working after transfer'));
		editor.setVisible(false);
		assert.equal(chatPane.hidden, true);
		sessions.createNewSession();
		assert.equal(chatPane.hidden, true);
		editor.setVisible(true);
		assert.equal(chatPane.hidden, false);
		const restored = editorFactoryRegistry.deserialize(editorFactoryRegistry.serialize(editorInput));
		assert.ok(restored instanceof ChatEditorInput);
		assert.equal(restored.paneId, 'session:session-1');
		assert.equal(restored.getName(), editorInput.getName());
		const sourceEditor = editor;
		const oldHost = host;
		host = dom.window.document.createElement('div');
		dom.window.document.body.append(host);
		editor = resources.add(inputServices.createInstance(ChatEditor));
		editor.create(host);
		await editor.setInput(editorInput, new AbortController().signal);
		editor.setVisible(true);
		const targetHandler = editorInput.closeHandler;
		sourceEditor.clearInput();
		assert.equal(editorInput.closeHandler, targetHandler);
		assert.equal(oldHost.querySelector('textarea'), null);
		assert.equal(host.querySelector('textarea'), input);
		const target = pane.element.querySelector('.ash-chat-view-tabs [role=tablist]');
		assert.ok(target);
		await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
		assert.equal(pane.element.querySelector('.ash-chat-view-tabs [role=tablist]'), null);
		await pane.returnSessionToChatView(editorInput.resource);
		assert.equal(host.querySelector('textarea'), null);
		assert.equal(input.value, 'Keep the running conversation draft');
		await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.Tabs);
		assert.equal(pane.element.querySelector('.ash-chat-view-tabs [role=tablist]'), target);
		await waitFor(() => pane.element.contains(input) && dom.window.document.activeElement === input);
		assert.equal(host.querySelector('textarea'), null);
		assert.equal(editorInput.closeHandler, undefined);
		assert.equal(input.value, 'Keep the running conversation draft');
		assert.equal(otherInput.value, 'A separate sidebar draft');
		assert.equal(dom.window.document.activeElement, input);
		assert.equal(sessions.active?.threadId, 'thread-1');
		assert.match(chatPane.textContent!, /Still working after transfer/u);
		assert.equal(subscriptions, beforeSubscriptions);
		assert.equal(fake.turnStartRequests.length, 0);
		assert.equal(fake.stopRequests.length, 0);
	} finally {
		transfer.clearData(DraggedEditorIdentifier.prototype);
		initializeTestLocalization('en');
	}
});

test('a new conversation in a List mode editor preserves the original draft', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, sessions, dom, inputServices, configuration, input, fake } = fixture;
	await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
	pane.setVisible(true);
	pane.layout(600, 0, 900);
	pane.toggleSessionsSidebar({ visible: true });
	typeChatText(dom.window, input, 'Retain this source draft');
	const original = resources.add(new ChatEditorInput(`session:${sessions.active!.session.sessionId}`, sessions.active!.session.title.get()));
	const host = dom.window.document.createElement('div');
	dom.window.document.body.append(host);
	using editor = inputServices.createInstance(ChatEditor);
	editor.create(host);
	await editor.setInput(original, new AbortController().signal);
	editor.setVisible(true);
	assert.equal(host.querySelector('textarea'), input);
	assert.equal(input.value, 'Retain this source draft');
	sessions.createNewSession('A separate sidebar draft');
	const replacement = resources.add(pane.createNewChatEditorInput(original));
	assert.match(replacement.paneId!, /^untitled:/u);
	assert.equal(host.querySelector('textarea'), input);
	assert.equal(input.value, 'Retain this source draft');
	editor.clearInput();
	await editor.setInput(replacement, new AbortController().signal);
	editor.setVisible(true);
	const next = host.querySelector<HTMLTextAreaElement>('textarea')!;
	assert.notEqual(next, input);
	assert.equal(next.value, '');
	assert.equal(input.value, 'Retain this source draft');
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(fake.stopRequests.length, 0);
});

for (const retire of ['clear', 'dispose', 'supersede', 'abort'] as const) test(`Chat editor cannot mount a late conversation after ${retire}`, async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, dom, inputServices, input, fake } = fixture;
	const host = dom.window.document.createElement('div');
	dom.window.document.body.append(host);
	const pendingView = new DeferredPromise<typeof pane>();
	let opens = 0;
	using editorServices = inputServices.createChild();
	editorServices.registerInstance(IViewsService, {
		getViewWithId: () => null,
		openView: () => ++opens === 1 ? pendingView.p : Promise.resolve(pane),
	} as unknown as IViewsService);
	const editor = resources.add(editorServices.createInstance(ChatEditor));
	editor.create(host);
	const controller = new AbortController();
	const first = resources.add(new ChatEditorInput('session:session-1', 'Original'));
	const opening = editor.setInput(first, controller.signal);
	const rejected = assert.rejects(opening);
	if (retire === 'clear') editor.clearInput();
	else if (retire === 'dispose') editor.dispose();
	else if (retire === 'abort') controller.abort();
	else {
		const replacement = resources.add(pane.createNewChatEditorInput());
		await editor.setInput(replacement, new AbortController().signal);
		editor.setVisible(true);
	}
	await pendingView.complete(pane);
	await rejected;
	assert.equal(host.contains(input), false);
	assert.equal(pane.element.contains(input), true);
	assert.equal(first.closeHandler, undefined);
	assert.equal(fake.turnStartRequests.length, 0);
});

test('Chat editor cancellation during catalog restoration leaves the original composer in its view', async () => {
	const initialization = new DeferredPromise<void>();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, undefined, initialization.p);
	using resources = fixture.resources;
	const { pane, sessions, dom, inputServices, input, fake } = fixture;
	const host = dom.window.document.createElement('div');
	dom.window.document.body.append(host);
	using editor = inputServices.createInstance(ChatEditor);
	editor.create(host);
	const unopened = sessions.createNewSession('Unopened conversation', undefined, undefined, false).composer!;
	const draft = resources.add(new ChatEditorInput(`untitled:${unopened.untitledSessionId}`));
	const opening = editor.setInput(draft, new AbortController().signal);
	const rejected = assert.rejects(opening);
	// The view is available, but its catalog still owns the pending restoration.
	await nextTask();
	editor.clearInput();
	await initialization.complete();
	await rejected;
	assert.equal(host.contains(input), false);
	assert.equal(pane.element.contains(input), true);
	assert.equal(pane.element.querySelector(`[data-untitled-session-id="${unopened.untitledSessionId}"]`), null);
	assert.equal(draft.closeHandler, undefined);
	assert.equal(fake.turnStartRequests.length, 0);
});

test('an independent draft editor keeps its widget when the first submission materializes its Session', async () => {
	const snapshot = (sessionId: string, threadId: string) => {
		const value = navigationThreadSnapshot(threadId);
		return { ...value, thread: { ...value.thread, sessionId }, transcript: { ...value.transcript, sessionId }, updates: [] };
	};
	const fixture = await createNavigationInputPane('{}', undefined, {
		_serviceBrand: undefined,
		read: async ({ sessionId, threadId }) => snapshot(sessionId, threadId),
		subscribe: async ({ sessionId, threadId }) => snapshot(sessionId, threadId),
	});
	using resources = fixture.resources;
	const { pane, sessions, dom, inputServices, fake } = fixture;
	const draft = sessions.createNewSession().composer!;
	await nextTask();
	const original = pane.element.querySelector<HTMLElement>('.ash-chat:not([hidden])')!;
	const composer = original.querySelector<HTMLTextAreaElement>('textarea')!;
	const input = new ChatEditorInput(`untitled:${draft.untitledSessionId}`, draft.title);
	const host = dom.window.document.createElement('div');
	dom.window.document.body.append(host);
	using editor = inputServices.createInstance(ChatEditor);
	editor.create(host);
	await editor.setInput(input, new AbortController().signal);
	editor.setVisible(true);
	editor.focus();
	await pane.acceptInput('Submit this independent draft');
	assert.equal(fake.turnStartRequests.length, 1);
	await waitFor(() => input.paneId === 'session:created');
	assert.equal(host.querySelector('.ash-chat'), original);
	assert.equal(host.querySelector('textarea'), composer);
	assert.equal(original.hidden, false);
	assert.equal(fake.turnStartRequests.length, 1);
	assert.equal(fake.turnStartRequests[0]?.threadId, 'created-thread');
	typeChatText(dom.window, composer, 'Keep the next unsent draft');
	editor.clearInput();
	await nextTask();
	assert.equal(pane.element.querySelector('.ash-chat:not([hidden])'), original);
	assert.equal(composer.value, 'Keep the next unsent draft');
	assert.equal(input.paneId, 'session:created');
});

for (const locale of ['en', 'zh-CN']) test(`Chat editor borrows one composer and restores its persisted draft in ${locale}`, async () => {
	initializeTestLocalization(locale);
	try {
		const fixture = await createNavigationInputPane();
		const { pane, sessions, input, dom, fake, storage, inputServices } = fixture;
		using resources = fixture.resources;
		assert.ok(pane instanceof ChatViewPane);
		assert.equal(pane.element.querySelector('.ash-chat-view-empty')?.textContent, locale === 'en' ? 'Start a new chat to begin.' : '新建聊天以开始。');
		const beforeSession = sessions.active!.session.sessionId;
		const beforeThread = sessions.active!.threadId;
		typeChatText(dom.window, input, 'Keep the unsent draft');
		let resolutions = 0;
		pane.addContext({ id: 'canvas-snapshot', kind: 'file', name: 'draft.txt', resolve: async () => { resolutions++; return { name: 'draft.txt', content: 'Captured unsaved code' }; } });
		await waitFor(() => readNewChatDraftState(storage, beforeThread)?.contexts.length === 1);
		const draft = (await pane.captureActiveDraft())!.draft;
		const host = dom.window.document.createElement('div');
		dom.window.document.body.append(host);
		using editor = inputServices.createInstance(ChatEditor);
		editor.create(host);
		const savedInput = editorFactoryRegistry.serialize(new ChatEditorInput());
		await editor.setInput(editorFactoryRegistry.deserialize(savedInput), new AbortController().signal);
		editor.setVisible(true);
		editor.layout(new Dimension(900, 600));
		editor.focus();
		assert.equal(host.querySelector('textarea'), input);
		assert.equal(dom.window.document.activeElement, input);
		assert.equal(sessions.active!.session.sessionId, beforeSession);
		assert.equal(sessions.active!.threadId, beforeThread);
		assert.deepEqual((await pane.captureActiveDraft())!.draft, draft);
		editor.setVisible(false);
		editor.setVisible(true);
		editor.focus();
		assert.equal(dom.window.document.activeElement, input);
		editor.clearInput();
		assert.equal(pane.element.querySelector('textarea'), input);
		assert.deepEqual((await pane.captureActiveDraft())!.draft, draft);
		assert.equal(fake.turnStartRequests.length, 0);
		assert.equal(resolutions, 1);
		await storage.flush();
		pane.dispose();
		const restored = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
		using restoredResources = restored.resources;
		await waitFor(() => restored.sessions.active?.threadId === beforeThread);
		assert.deepEqual((await restored.pane.captureActiveDraft())!.draft, draft);
		assert.equal(restored.fake.turnStartRequests.length, 0);
	} finally { initializeTestLocalization('en'); }
});

test('Chat welcome follows draft navigation in Chinese', async () => {
	initializeTestLocalization('zh-CN');
	try {
		const { resources, pane, sessions, chatPane } = await createNavigationInputPane();
		using fixture = resources;
		assert.equal(chatPane.querySelector<HTMLElement>('.ash-chat-welcome')?.hidden, true);
		const draft = sessions.createNewSession().composer!;
		await nextTask();
		const draftPane = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat:not([hidden])')!;
		const welcome = draftPane.querySelector<HTMLElement>('.ash-chat-welcome')!;
		assert.equal(draftPane.dataset.untitledSessionId, draft.untitledSessionId);
		assert.equal(welcome.hidden, false);
		assert.equal(welcome.querySelector('h2')?.textContent, '与智能体一起开发');
		assert.equal(welcome.querySelector('p')?.textContent, '请核实 AI 生成的回复中的重要细节。');
		sessions.selectThread('session-1', 'thread-1');
		assert.equal(draftPane.hidden, true);
		assert.equal(chatPane.hidden, false);
	} finally { resetNlsResolver(); }
});

for (const locale of ['en', 'zh-CN']) {
	test(`Code session history recovery preserves the draft and attachments without sending in ${locale}`, async () => {
		initializeTestLocalization(locale);
		try {
			let subscriptions = 0;
			const pending = new DeferredPromise<import('../../../platform/agentHost/common/agent.js').ThreadSubscription>();
			const fixture = await createNavigationInputPane('{}', undefined, {
				_serviceBrand: undefined,
				subscribe: async () => {
					subscriptions++;
					if (subscriptions === 1) throw new Error('History fixture unavailable');
					return pending.p;
				},
			});
			using resources = fixture.resources;
			const { pane, fake, chatPane, input, dom } = fixture;
			const recovery = chatPane.querySelector<HTMLElement>('.ash-chat-history-status')!;
			await waitFor(() => !recovery.hidden);
			const retry = recovery.querySelector<HTMLButtonElement>('button')!;
			assert.equal(retry.textContent, locale === 'en' ? 'Retry loading session' : '重新加载会话');
			assert.match(recovery.textContent!, locale === 'en' ? /Could not load session history/u : /无法加载会话历史/u);
			typeChatText(dom.window, input, 'Keep this draft');
			pane.addContext({ id: 'history-file', kind: 'file', name: 'fixture.txt', resolve: async () => ({ name: 'fixture.txt', content: 'Synthetic context' }) });
			const originalDraft = input.value;
			await pane.acceptInput();
			assert.equal(fake.turnStartRequests.length, 0);
			retry.focus();
			const help = AccessibleViewRegistry.getImplementations().filter(provider => provider.type === AccessibleViewType.Help && provider.name.startsWith('chatHistory-')).map(provider => provider.getProvider({} as ServicesAccessor)).find(provider => provider !== undefined);
			assert.ok(help);
			assert.match(help.provideContent(), locale === 'en' ? /never sends a message/u : /不会发送消息/u);
			retry.click();
			retry.click();
			assert.equal(retry.disabled, true);
			assert.equal(recovery.getAttribute('aria-busy'), 'true');
			assert.equal(subscriptions, 2);
			await pending.complete({ ...navigationThreadSnapshot('thread-1'), updates: [] });
			await waitFor(() => recovery.hidden === true);
			await waitFor(() => dom.window.document.activeElement === input);
			assert.equal(input.value, originalDraft);
			assert.deepEqual((await pane.captureActiveDraft())?.draft.contexts?.map(context => context.name), ['fixture.txt']);
			assert.equal(fake.turnStartRequests.length, 0);
			await pane.acceptInput();
			assert.deepEqual(fake.turnStartRequests.map(request => request.input), [[{ type: 'text', text: 'Keep this draft ' }, { type: 'context', name: 'fixture.txt', content: 'Synthetic context' }]]);
		} finally { resetNlsResolver(); }
	});
}

test('archived Chat shows its transcript and blocks the composer in Chinese', async () => {
	initializeTestLocalization('zh-CN');
	try {
		const fixture = await createNavigationInputPane('{}', undefined, {
			_serviceBrand: undefined,
			subscribe: async ({ threadId }) => {
				const snapshot = navigationThreadSnapshot(threadId);
				return { ...snapshot, thread: { ...snapshot.thread, status: 'archived' }, updates: [] };
			},
		});
		using resources = fixture.resources;
		const { pane, fake, chatPane } = fixture;
		const banner = chatPane.querySelector<HTMLElement>('.ash-chat-readonly-banner')!;
		await waitFor(() => !banner.hidden);
		assert.equal(banner.querySelector('[role="status"]')?.textContent, '已归档');
		assert.equal(chatPane.classList.contains('ash-chat-readonly'), true);
		assert.equal(banner.querySelector('button')?.hidden, true);
		await pane.acceptInput();
		assert.equal(fake.turnStartRequests.length, 0);
	} finally { resetNlsResolver(); }
});

test('Chat history recovery actions expire across A-B-A selection and pane disposal', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	const requested: string[] = [];
	const released: string[] = [];
	let pending: DeferredPromise<import('../../../platform/agentHost/common/agent.js').ThreadSubscription> | undefined;
	using chat = createChatService({
		...fake.api, thread: {
			...fake.api.thread,
			subscribe: async ({ threadId }) => {
				requested.push(threadId);
				if (threadId === 'thread-1') {
					if (pending) return pending.p;
					throw new Error('Synthetic load failure');
				}
				return { ...navigationThreadSnapshot(threadId), updates: [] };
			},
			unsubscribe: async ({ threadId }) => { released.push(threadId); },
		}
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const retired = model.historyStatus!;
	await model.selectThread({ session: activeSession, threadId: 'thread-2' });
	await model.selectThread({ session: activeSession, threadId: 'thread-1' });
	await retired.action.run();
	assert.deepEqual(requested, ['thread-1', 'thread-2', 'thread-1']);
	assert.equal(model.historyStatus?.kind, 'history');
	const current = model.historyStatus!;
	pending = new DeferredPromise();
	const retry = current.action.run();
	assert.equal(current.action.run(), retry);
	model.dispose();
	await pending.complete({ ...navigationThreadSnapshot('thread-1'), updates: [] });
	await retry;
	await current.action.run();
	await waitFor(() => released.includes('thread-1'));
	assert.deepEqual(requested, ['thread-1', 'thread-2', 'thread-1', 'thread-1']);
	assert.equal(model.thread, undefined);
});

test('Chat live-update recovery reloads retained content and keeps repeated failures recoverable', async () => {
	const activeSession = session('session-1', 'thread-1');
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	let reads = 0;
	using chat = createChatService({
		...fake.api, thread: {
			...fake.api.thread,
			read: async () => {
				if (++reads < 3) throw new Error('Synthetic refresh failure');
				const snapshot = navigationThreadSnapshot('thread-1');
				return { ...snapshot, thread: { ...snapshot.thread, sequence: 2 }, transcript: { ...snapshot.transcript, durableSequence: 2 } };
			},
		}
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	const retained = model.thread;
	fake.emit({ method: 'session/thread/update', params: { sessionId: 'session-1', threadId: 'thread-1', durableSequence: 2, update: { type: 'committed', event: { type: 'turnFailed', threadId: 'thread-1', turnId: 'turn-1', error: { code: 'modelInvocationFailed', message: 'Synthetic turn failure', retryable: true } } } } });
	await waitFor(() => model.historyStatus?.kind === 'live');
	assert.equal(model.thread?.threadId, retained?.threadId);
	await model.historyStatus!.action.run();
	assert.equal(model.historyStatus?.kind, 'live');
	assert.equal(model.inputState.inputBlocked, true);
	await model.historyStatus!.action.run();
	assert.deepEqual({ reads, status: model.historyStatus, blocked: model.inputState.inputBlocked, phase: model.state, sent: fake.turnStartRequests.length }, { reads: 3, status: undefined, blocked: false, phase: 'ready', sent: 0 });
});

test('Chat tabs retain independent drafts and closing only removes the opened presentation', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, sessions, dom, input, fake } = fixture;
	const title = chatTitleContent(pane);
	assert.equal(pane.partTitleProjection.hideContainerSelector, true);
	assert.equal(title.querySelectorAll('[role=tab]').length, 1);
	assert.ok(title.querySelector('.ash-workbench-tabs-control'));
	typeChatText(dom.window, input, 'Keep the first draft');
	await pane.captureActiveDraft();
	const draft = sessions.createNewSession().composer!;
	await nextTask();
	const second = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
	typeChatText(dom.window, second, 'Keep the second draft');
	await pane.captureActiveDraft();
	assert.equal(title.querySelectorAll('[role=tab]').length, 2);
	title.querySelector<HTMLButtonElement>('.ash-tab-label')!.click();
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	assert.equal(input.value, 'Keep the first draft');
	const closedTab = title.querySelectorAll<HTMLButtonElement>('.ash-tab-label')[1]!;
	closedTab.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
	await waitFor(() => title.querySelectorAll('[role=tab]').length === 1);
	assert.equal(sessions.untitledSessions[0]?.untitledSessionId, draft.untitledSessionId);
	assert.equal(sessions.sessions[0]?.isArchived.get(), false);
	assert.equal(fake.turnStartRequests.length, 0);
	sessions.selectUntitledSession(draft.untitledSessionId);
	await waitFor(() => pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')?.value === 'Keep the second draft');
	assert.equal(title.querySelectorAll('[role=tab]').length, 2);
	assert.equal(pane.element.querySelector('.ash-chat:not([hidden])')?.closest('[role=tabpanel]')?.getAttribute('aria-labelledby'), title.querySelector('[role=tab][aria-selected=true]')?.id);
});

for (const locale of ['en', 'zh-CN']) {
	test(`Chat tab menu captures a background branch and restores keyboard focus (${locale})`, async () => {
		initializeTestLocalization(locale);
		try {
			const f = await createNavigationInputPane();
			using resources = f.resources;
			f.sessions.selectThread('session-1', 'thread-2');
			await nextTask();
			const draft = f.sessions.createNewSession().composer!;
			await nextTask();
			const title = chatTitleContent(f.pane);
			const document = f.dom.window.document;
			document.body.append(title);
			const labels = title.querySelectorAll<HTMLButtonElement>('.ash-tab-label');
			let menu: IContextMenuDelegate | undefined;
			f.contextMenus.showContextMenu = value => { menu = value as IContextMenuDelegate; };
			labels[0]!.dispatchEvent(new f.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
			assert.ok(menu);
			assert.equal(f.sessions.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
			const actions = menu.getActions().filter(action => !(action instanceof Separator));
			assert.deepEqual(actions.map(action => action.label), locale === 'en'
				? ['Rename', 'Fork', 'Pin', 'Open in new window', 'Split Right', 'Split Down', 'Move Chat to Editor Area', 'Close', 'Close Others', 'Close to the Right', 'Close All', 'Chat Settings']
				: ['重命名', '分叉', '置顶', '在新窗口中打开', '向右拆分', '向下拆分', '将聊天移至编辑器区域', '关闭', '关闭其他', '关闭右侧', '全部关闭', '聊天设置']);
			assert.equal(actions.find(action => action.id === ForkConversationActionId)?.enabled, true);
			const calls: { id: string; args: readonly unknown[]; }[] = [];
			f.commands.executeCommand = async <T>(id: string, ...args: readonly unknown[]): Promise<T> => {
				calls.push({ id, args });
				return undefined as T;
			};
			f.sessions.selectThread('session-1', 'thread-1');
			for (const id of ['agentSession.rename', ForkConversationActionId, 'sessions.list.togglePin', 'workbench.action.chat.openSettings']) {
				await actions.find(action => action.id === id)!.run();
			}
			assert.deepEqual(calls, [
				{ id: 'agentSession.rename', args: ['session-1'] },
				{ id: ForkConversationActionId, args: [{ sessionId: 'session-1', threadId: 'thread-2' }] },
				{ id: 'sessions.list.togglePin', args: ['session-1'] },
				{ id: 'workbench.action.chat.openSettings', args: [] },
			]);
			// The menu service restores focus to a visible tab. JSDOM has no layout.
			const tab = labels[1]!;
			Object.defineProperty(tab, 'getClientRects', { value: () => [new f.dom.window.DOMRect(0, 0, 100, 20)] });
			Object.defineProperty(f.dom.window.Element.prototype, 'scrollTo', { value: () => { } });
			using menus = f.inputServices.createInstance(BrowserContextMenuService);
			f.contextMenus.showContextMenu = value => {
				menu = value as IContextMenuDelegate;
				menus.showContextMenu(value);
			};
			tab.focus();
			tab.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
			assert.equal(menu.getActions().find(action => action.id === ForkConversationActionId)?.enabled, false);
			assert.equal(menu.getActions().find(action => action.id === 'chat.closeTabsToRight')?.enabled, false);
			assert.equal(document.activeElement?.getAttribute('role'), 'menu');
			document.activeElement!.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			assert.equal(document.activeElement, tab);
			assert.equal(f.sessions.active?.threadId, 'thread-1');
			assert.equal(f.fake.turnStartRequests.length, 0);
		} finally { resetNlsResolver(); }
	});
}

for (const command of ['chat.closeTab', 'chat.closeOtherTabs', 'chat.closeTabsToRight', 'chat.closeAllTabs'] as const) {
	test(`Chat tab menu ${command} preserves sessions and unsent drafts`, async () => {
		const f = await createNavigationInputPane();
		using resources = f.resources;
		f.layout.hasFocus = () => false;
		typeChatText(f.dom.window, f.input, 'Keep original draft');
		await f.pane.captureActiveDraft();
		const drafts = [f.sessions.createNewSession('Middle').composer!, f.sessions.createNewSession('Right').composer!];
		await nextTask();
		const input = f.pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
		typeChatText(f.dom.window, input, 'Keep right draft');
		const title = chatTitleContent(f.pane);
		let menu: IContextMenuDelegate | undefined;
		f.contextMenus.showContextMenu = value => { menu = value as IContextMenuDelegate; };
		title.querySelectorAll<HTMLButtonElement>('.ash-tab-label')[1]!.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
		assert.ok(menu);
		await menu.getActions().find(action => action.id === command)!.run();
		const saved = JSON.parse(f.storage.get('chat.viewState', StorageScope.WORKSPACE)!);
		const middle = `untitled:${drafts[0]!.untitledSessionId}`;
		const right = `untitled:${drafts[1]!.untitledSessionId}`;
		assert.deepEqual(saved.opened, {
			'chat.closeTab': ['session:session-1', right],
			'chat.closeOtherTabs': [middle],
			'chat.closeTabsToRight': ['session:session-1', middle],
			'chat.closeAllTabs': [right],
		}[command]);
		if (command === 'chat.closeAllTabs') assert.equal(f.layout.isPartVisible('chat'), false);
		if (command === 'chat.closeTab') {
			title.querySelector<HTMLButtonElement>('.ash-tab-label')!.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
			const reopen = menu.getActions().find(action => action.id === 'chat.reopenClosedTab');
			assert.ok(reopen?.enabled);
			await reopen.run();
			assert.deepEqual(JSON.parse(f.storage.get('chat.viewState', StorageScope.WORKSPACE)!).opened, ['session:session-1', middle, right]);
			assert.equal(f.sessions.activeUntitledSession?.untitledSessionId, drafts[0]!.untitledSessionId);
		}
		f.sessions.selectUntitledSession(drafts[1]!.untitledSessionId);
		await waitFor(() => f.pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')?.value === 'Keep right draft');
		f.sessions.selectThread('session-1', 'thread-1');
		assert.equal(f.input.value, 'Keep original draft');
		assert.equal(f.sessions.untitledSessions.length, 2);
		assert.equal(f.fake.archiveRequests.length, 0);
		assert.equal(f.fake.stopRequests.length, 0);
		assert.equal(f.fake.turnStartRequests.length, 0);
	});
}

for (const kind of ['session', 'untitled'] as const) {
	for (const trigger of ['click', 'Delete'] as const) {
		test(`Closing the last ${kind} Chat tab by ${trigger} hides the Chat part and retains its draft`, async () => {
			const fixture = await createNavigationInputPane();
			using resources = fixture.resources;
			const { pane, sessions, dom, fake, layout, commandServices } = fixture;
			const title = chatTitleContent(pane);
			if (kind === 'untitled') {
				sessions.createNewSession();
				await nextTask();
				title.querySelector<HTMLButtonElement>('.ash-tab-label')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
				await waitFor(() => title.querySelectorAll('[role=tab]').length === 1);
			}
			const editor = dom.window.document.createElement('button');
			dom.window.document.body.append(editor);
			layout.showPart('editor');
			layout.hasFocus = partId => partId === 'chat' && title.contains(dom.window.document.activeElement);
			commandServices.registerInstance(IEditorGroupsService, { _serviceBrand: undefined, activeGroup: { focus: () => editor.focus() } } as IEditorGroupsService);
			const input = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
			typeChatText(dom.window, input, 'Keep the final chat draft');
			const selection = { active: sessions.active, untitled: sessions.activeUntitledSession, drafts: sessions.untitledSessions.length };
			const label = title.querySelector<HTMLButtonElement>('.ash-tab-label')!;
			label.focus();
			if (trigger === 'click') {
				title.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!.click();
			} else {
				label.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
			}
			await waitFor(() => !layout.isPartVisible('chat'));
			assert.equal(dom.window.document.activeElement, editor);
			assert.deepEqual({ active: sessions.active, untitled: sessions.activeUntitledSession, drafts: sessions.untitledSessions.length }, selection);
			assert.equal(title.querySelectorAll('[role=tab]').length, 1);
			assert.equal(fake.archiveRequests.length, 0);
			assert.equal(fake.stopRequests.length, 0);
			assert.equal(fake.turnStartRequests.length, 0);
			layout.showPart('chat');
			assert.equal(pane.element.querySelector('.ash-chat:not([hidden]) .ash-chat-textarea-input'), input);
			assert.equal(input.value, 'Keep the final chat draft');
		});
	}
}

test('Chat restores opened tabs and leaves closed sessions available in the catalog', async () => {
	using tracking = installDisposableTracker(new DisposableTracker());
	using storage = createTestStorage();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	const { pane, sessions, dom } = fixture;
	const draft = sessions.createNewSession().composer!;
	await nextTask();
	const input = pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')!;
	typeChatText(dom.window, input, 'Restore this open draft');
	await pane.captureActiveDraft();
	const tabs = chatTitleContent(pane).querySelectorAll<HTMLButtonElement>('.ash-tab-label');
	tabs[0]!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
	await waitFor(() => chatTitleContent(pane).querySelectorAll('[role=tab]').length === 1);
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	assert.deepEqual(saved.opened, [`untitled:${draft.untitledSessionId}`]);
	fixture.resources.dispose();
	const reopened = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	using resources = reopened.resources;
	await waitFor(() => reopened.pane.element.querySelector<HTMLTextAreaElement>('.ash-chat:not([hidden]) .ash-chat-textarea-input')?.value === 'Restore this open draft');
	assert.equal(chatTitleContent(reopened.pane).querySelectorAll('[role=tab]').length, 1);
	assert.equal(reopened.sessions.sessions[0]?.sessionId, 'session-1');
	reopened.sessions.selectThread('session-1', 'thread-1');
	await nextTask();
	assert.equal(chatTitleContent(reopened.pane).querySelectorAll('[role=tab]').length, 2);
});

test('Chat restores the selected fork of an inactive session tab', async () => {
	using storage = createTestStorage();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	fixture.sessions.selectThread('session-1', 'thread-2');
	const draft = fixture.sessions.createNewSession().composer!;
	await fixture.pane.captureActiveDraft();
	const saved = JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!);
	assert.equal(saved.threads['session:session-1'], 'thread-2');
	fixture.resources.dispose();
	const reopened = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	using resources = reopened.resources;
	assert.equal(reopened.sessions.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
	chatTitleContent(reopened.pane).querySelector<HTMLButtonElement>('.ash-tab-label')!.click();
	assert.equal(reopened.sessions.active?.threadId, 'thread-2');
});

test('Sessions layout is explicit, persists across recreation and starts with full Chat', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, commands, configuration } = fixture;
	const sidebar = pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	assert.equal(sidebar.hidden, true);
	assert.equal(configuration.getValue(AGENT_SESSIONS_PRESENTATION_SETTING), AgentSessionsPresentation.Tabs);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	assert.equal(sidebar.hidden, true);
	const snapshot = await configuration.read();
	resources.dispose();
	const reopened = await createNavigationInputPane(snapshot.source);
	using reopenedResources = reopened.resources;
	assert.equal(reopened.configuration.getValue(AGENT_SESSIONS_PRESENTATION_SETTING), AgentSessionsPresentation.List);
	assert.equal(reopened.pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')?.hidden, true);
	reopened.pane.toggleSessionsSidebar();
	assert.equal(reopened.pane.element.querySelector('.ash-chat-body')?.classList.contains('sessions-sidebar-visible'), true);
});

for (const presentation of [AgentSessionsPresentation.Tabs, AgentSessionsPresentation.List]) {
	for (const width of [380, 720]) {
		test(`Sessions button waits for its layout setting before revealing ${presentation} at ${width}px`, async () => {
			const fixture = await createNavigationInputPane(JSON.stringify({
				[AGENT_SESSIONS_PRESENTATION_SETTING]: presentation,
				[ChatConfiguration.ChatViewSessionsOrientation]: 'stacked',
			}));
			using resources = fixture.resources;
			const { pane, commands, configuration, layout, input, dom } = fixture;
			pane.layout(600, 0, width);
			const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
			const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
			const wasHidden = sidebar.hidden;
			input.value = 'Keep this draft while saving';
			input.focus();
			const saving = new DeferredPromise<void>();
			const releaseSave = new DeferredPromise<void>();
			const updateValue = configuration.updateValue.bind(configuration);
			configuration.updateValue = async (key, value) => {
				assert.equal(key, ChatConfiguration.ChatViewSessionsOrientation);
				await saving.complete();
				await releaseSave.p;
				await updateValue(key, value);
			};
			const resize = layout.setPartSize.bind(layout);
			const requests: WorkbenchPartId[] = [];
			layout.setPartSize = (part, size) => {
				requests.push(part);
				resize(part, size);
				pane.layout(size.height, 0, size.width);
			};
			const opening = commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
			await saving.p;
			try {
				assert.equal(sidebar.hidden, wasHidden);
				assert.equal(body.classList.contains('sessions-side-by-side'), false);
				assert.equal(dom.window.document.activeElement, input);
				assert.deepEqual(requests, []);
			} finally {
				await releaseSave.complete();
				await opening;
			}
			assert.equal(sidebar.hidden, false);
			assert.equal(body.classList.contains('sessions-side-by-side'), true);
			assert.equal(sidebar.contains(dom.window.document.activeElement), true);
			assert.equal(body.querySelector('.ash-chat-textarea-input'), input);
			assert.equal(input.value, 'Keep this draft while saving');
		});
	}

	test(`Sessions button widens its host from ${presentation} without replacing the draft`, async () => {
		const fixture = await createNavigationInputPane(JSON.stringify({
			[AGENT_SESSIONS_PRESENTATION_SETTING]: presentation,
			[ChatConfiguration.ChatViewSessionsOrientation]: 'stacked',
		}));
		using resources = fixture.resources;
		const { pane, commands, configuration, layout, input, dom } = fixture;
		pane.layout(600, 0, 380);
		input.value = 'Keep this draft';
		input.focus();
		const resize = layout.setPartSize.bind(layout);
		const requests: WorkbenchPartId[] = [];
		layout.setPartSize = (part, size) => {
			requests.push(part);
			resize(part, size);
			pane.layout(size.height, 0, size.width);
		};
		await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
		const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
		const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
		assert.deepEqual(requests, ['chat']);
		assert.equal(layout.getPartSize('chat').width, 720);
		assert.equal(body.classList.contains('sessions-side-by-side'), true);
		assert.equal(sidebar.hidden, false);
		assert.equal(configuration.getValue(AGENT_SESSIONS_PRESENTATION_SETTING), presentation);
		assert.equal(configuration.getValue(ChatConfiguration.ChatViewSessionsOrientation), 'sideBySide');
		assert.equal(body.querySelector('.ash-chat-textarea-input'), input);
		assert.equal(input.value, 'Keep this draft');
		assert.equal(sidebar.contains(dom.window.document.activeElement), true);
		await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
		assert.equal(sidebar.hidden, true);
		assert.equal(dom.window.document.activeElement, input);
		assert.equal(layout.getPartSize('chat').width, 380);
		assert.deepEqual(requests, ['chat', 'chat']);
	});
}

test('Sessions button docks an already visible stacked list and restores its normal host width', async () => {
	const fixture = await createNavigationInputPane(JSON.stringify({ [AGENT_SESSIONS_PRESENTATION_SETTING]: AgentSessionsPresentation.List }));
	using resources = fixture.resources;
	const { pane, commands, layout, input } = fixture;
	const resize = layout.setPartSize.bind(layout);
	layout.setPartSize = (part, size) => {
		resize(part, size);
		pane.layout(size.height, 0, size.width);
	};
	layout.setPartSize('chat', new Dimension(720, 600));
	layout.setPartSize('chat', new Dimension(380, 600));
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	assert.equal(sidebar.hidden, false);
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	assert.equal(fixture.commandServices.get(IContextKeyService).getValue('agentSessionsViewerOrientation'), AgentSessionsViewerOrientation.Stacked);
	input.value = 'Keep the stacked draft';
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.equal(body.classList.contains('sessions-side-by-side'), true);
	assert.equal(sidebar.hidden, false);
	assert.equal(fixture.commandServices.get(IContextKeyService).getValue('agentSessionsViewerOrientation'), AgentSessionsViewerOrientation.SideBySide);
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.equal(layout.getPartSize('chat').width, 380);
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	assert.equal(body.querySelector('.ash-chat-textarea-input'), input);
	assert.equal(input.value, 'Keep the stacked draft');
});

test('Sessions expansion expands a constrained Chat part and keeps the original composer', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, commands, layout, input } = fixture;
	pane.layout(600, 0, 380);
	let size = new Dimension(380, 600);
	layout.getPartSize = () => size;
	layout.setPartSize = (_part, requested) => {
		size = new Dimension(Math.min(580, requested.width), requested.height);
		pane.layout(size.height, 0, size.width);
	};
	const maximized: boolean[] = [];
	layout.setEditorHiddenByChat = value => {
		maximized.push(value);
		size = new Dimension(1000, 600);
		pane.layout(size.height, 0, size.width);
	};
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.deepEqual(maximized, [true]);
	assert.equal(pane.element.querySelector('.ash-chat-body')!.classList.contains('sessions-side-by-side'), true);
	assert.equal(pane.element.querySelector('.ash-chat-textarea-input'), input);
});

test('Sessions expansion follows a moved Chat and leaves horizontal Panel sizing to the Workbench', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, commands, layout, commandServices } = fixture;
	const descriptors = commandServices.get(IViewDescriptorService);
	descriptors.getViewContainerLocation = () => ViewContainerLocation.Sidebar;
	pane.layout(600, 0, 380);
	const requests: WorkbenchPartId[] = [];
	const resize = layout.setPartSize.bind(layout);
	layout.setPartSize = (part, size) => {
		requests.push(part);
		resize(part, size);
		pane.layout(size.height, 0, size.width);
	};
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.deepEqual(requests, ['sidebar']);
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	descriptors.getViewContainerLocation = () => ViewContainerLocation.Panel;
	layout.getPanelPosition = () => Position.BOTTOM;
	await commands.executeCommand(TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID);
	assert.deepEqual(requests, ['sidebar', 'sidebar']);
	assert.equal(pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!.hidden, false);
	assert.equal(pane.element.querySelector('.ash-chat-body')!.classList.contains('sessions-side-by-side'), false);
});

test('List mode opens a right sidebar at the width boundary without replacing the composer or stealing focus', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, configuration, input, dom, sessions } = fixture;
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	typeChatText(dom.window, input, 'Keep this draft while changing width');
	input.focus();
	// Chat has no intrinsic minimum; the hosting auxiliary Part supplies its 170px floor.
	assert.equal(pane.minimumWidth, 0);
	pane.layout(600, 0, 170);
	assert.equal(sidebar.hidden, true);
	pane.layout(600, 0, 599);
	await configuration.updateValue(AGENT_SESSIONS_PRESENTATION_SETTING, AgentSessionsPresentation.List);
	assert.equal(sidebar.hidden, true);
	pane.layout(600, 0, 600);
	assert.equal(body.classList.contains('sessions-side-by-side'), true);
	assert.equal(sidebar.hidden, false);
	assert.equal(dom.window.document.activeElement, input);
	assert.equal(body.querySelector('.ash-chat:not([hidden]) .ash-chat-textarea-input'), input);
	const tree = await waitForSessionsTree(pane);
	tree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
	tree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(sidebar.hidden, false);
	assert.equal(dom.window.document.activeElement, input);
	pane.layout(600, 0, 599);
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	assert.equal(sidebar.hidden, false);
	tree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
	tree.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(sidebar.hidden, true);
	assert.equal(input.value, 'Keep this draft while changing width');
	pane.layout(600, 0, 720);
	assert.equal(sidebar.hidden, false);
	assert.equal(sessions.active?.session.sessionId, 'session-1');
	assert.equal(dom.window.document.activeElement, input);
});

test('Sessions separator resizes with the keyboard, keeps its preferred width and restores it with the view', async () => {
	using storage = createTestStorage();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	const { pane, commands, dom, input } = fixture;
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	const sash = body.querySelector<HTMLElement>('[role=separator]')!;
	assert.equal(sash.hidden, true);
	assert.equal(sash.tabIndex, -1);
	pane.layout(600, 0, 900);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	assert.equal(sash.hidden, false);
	assert.equal(sash.getAttribute('aria-controls'), sidebar.id);
	sash.focus();
	sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
	assert.equal(sidebar.style.flexBasis, '310px');
	assert.equal(sash.getAttribute('aria-valuenow'), '310');
	assert.equal(dom.window.document.activeElement, sash);
	pane.layout(600, 0, 600);
	assert.equal(sidebar.style.flexBasis, '300px');
	pane.layout(600, 0, 900);
	assert.equal(sidebar.style.flexBasis, '310px');
	pane.layout(600, 0, 599);
	assert.equal(sash.hidden, true);
	assert.equal(sash.tabIndex, -1);
	assert.equal(sidebar.style.flexBasis, '');
	assert.equal(dom.window.document.activeElement, input);
	fixture.resources.dispose();
	const restored = await createNavigationInputPane(JSON.stringify({ [AGENT_SESSIONS_PRESENTATION_SETTING]: AgentSessionsPresentation.List }), undefined, { _serviceBrand: undefined }, storage);
	using resources = restored.resources;
	restored.pane.layout(600, 0, 900);
	const restoredSidebar = restored.pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	assert.equal(restoredSidebar.style.flexBasis, '310px');
	const restoredSash = restored.pane.element.querySelector<HTMLElement>('.ash-chat-body > [role=separator]')!;
	restoredSash.dispatchEvent(new restored.dom.window.MouseEvent('dblclick', { bubbles: true }));
	assert.equal(restoredSidebar.style.flexBasis, '300px');
	assert.equal(JSON.parse(storage.get('chat.viewState', StorageScope.WORKSPACE)!).sessionsSidebarWidth, 300);
});

test('Sessions separator constrains both columns and gives focus back when collapsed', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, commands, dom, input } = fixture;
	pane.layout(600, 0, 720);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	const sash = pane.element.querySelector<HTMLElement>('.ash-chat-body > [role=separator]')!;
	const sidebar = pane.element.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	for (const [key, width, position] of [['ArrowLeft', '420px', '420'], ['ArrowRight', '200px', '200']]) {
		for (let step = 0; step < 50; step++) sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
		assert.equal(sidebar.style.flexBasis, width);
		assert.equal(sash.getAttribute('aria-valuenow'), position);
	}
	input.focus();
	pane.toggleSessionsSidebar();
	pane.toggleSessionsSidebar();
	sash.focus();
	sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(sidebar.hidden, true);
	assert.equal(sash.hidden, true);
	assert.equal(dom.window.document.activeElement, input);
});

test('dragging Sessions past the snap threshold persists stacked layout without replacing the composer', async () => {
	using storage = createTestStorage();
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined }, storage);
	using resources = fixture.resources;
	const { pane, commands, dom, input, configuration } = fixture;
	pane.layout(600, 0, 900);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	const sash = body.querySelector<HTMLElement>('[role=separator]')!;
	typeChatText(dom.window, input, 'Keep the stacked draft');
	sash.focus();
	sash.dispatchEvent(new dom.window.MouseEvent('pointerdown', { button: 0, clientX: 0, bubbles: true }));
	dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 200 }));
	assert.equal(body.classList.contains('sessions-side-by-side'), true);
	assert.equal(sidebar.style.flexBasis, '200px');
	dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 201 }));
	dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 250 }));
	dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup'));
	await waitFor(() => configuration.getValue(ChatConfiguration.ChatViewSessionsOrientation) === 'stacked');
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	assert.equal(sidebar.hidden, false);
	assert.equal(sash.hidden, true);
	assert.equal(dom.window.document.activeElement, input);
	assert.equal(body.querySelector('.ash-chat:not([hidden]) .ash-chat-textarea-input'), input);
	assert.equal(input.value, 'Keep the stacked draft');
	pane.layout(600, 0, 580);
	pane.layout(600, 0, 950);
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	const snapshot = await configuration.read();
	await commands.executeCommand('agentSessions.showAgentSessionsSidebar');
	assert.equal(body.classList.contains('sessions-side-by-side'), true);
	assert.equal(sash.hidden, false);
	await commands.executeCommand('agentSessions.hideAgentSessionsSidebar');
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	await assert.rejects(configuration.updateValue(ChatConfiguration.ChatViewSessionsOrientation, 'diagonal'), /Invalid session list orientation/);
	resources.dispose();
	const restored = await createNavigationInputPane(snapshot.source, undefined, { _serviceBrand: undefined }, storage);
	using restoredResources = restored.resources;
	restored.pane.layout(600, 0, 950);
	assert.equal(restored.pane.element.querySelector('.ash-chat-body')!.classList.contains('sessions-side-by-side'), false);
});

test('automatic layout respects manual collapse and Tabs require an explicit sidebar open', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { pane, commands } = fixture;
	const body = pane.element.querySelector<HTMLElement>('.ash-chat-body')!;
	const sidebar = body.querySelector<HTMLElement>('.ash-chat-sessions-sidebar')!;
	pane.layout(600, 0, 720);
	assert.equal(sidebar.hidden, true);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	assert.equal(sidebar.hidden, false);
	pane.toggleSessionsSidebar();
	assert.equal(sidebar.hidden, true);
	pane.layout(600, 0, 599);
	pane.layout(600, 0, 900);
	assert.equal(sidebar.hidden, true);
	pane.toggleSessionsSidebar();
	assert.equal(sidebar.hidden, false);
	sidebar.querySelector<HTMLButtonElement>('.ash-chat-sessions-new')!.click();
	assert.equal(sidebar.hidden, false);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationTabs');
	assert.equal(sidebar.hidden, true);
	assert.equal(body.classList.contains('sessions-side-by-side'), false);
	pane.toggleSessionsSidebar();
	assert.equal(sidebar.hidden, false);
	assert.equal(body.classList.contains('sessions-side-by-side'), true);
	await commands.executeCommand('workbench.action.chat.setAgentSessionsPresentationList');
	assert.equal(sidebar.hidden, false);
	sidebar.querySelector<HTMLInputElement>('.ash-agent-sessions-search')!.focus();
	body.dispatchEvent(new fixture.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(sidebar.hidden, true);
	pane.layout(600, 0, 950);
	assert.equal(sidebar.hidden, true);
});

test('Sessions migrates legacy automatic layout once while preserving profile comments and other settings', async () => {
	const source = '{\n // Keep this comment\n "chat.viewSessions.orientation": "auto",\n "editor.wordWrap": "on",\n}';
	using files = new TestConfigurationFiles(source);
	using configuration = new WorkbenchConfigurationService({ files });
	await configuration.reloadConfiguration();
	const snapshot = await configuration.read();
	assert.ok(snapshot.source.includes('// Keep this comment'));
	assert.ok(snapshot.source.includes('"editor.wordWrap": "on"'));
	assert.deepEqual(parseJsonDocument(snapshot.source, { allowComments: true, allowTrailingComma: true }).value, { [AGENT_SESSIONS_PRESENTATION_SETTING]: AgentSessionsPresentation.List, 'editor.wordWrap': 'on' });
	await configuration.reloadConfiguration();
	assert.equal((await configuration.read()).source, snapshot.source);
});

test('Sessions migration preserves stacked and side-by-side preferences and an explicit Tabs choice', async () => {
	for (const orientation of ['stacked', 'sideBySide']) {
		for (const presentation of [undefined, AgentSessionsPresentation.Tabs]) {
			using files = new TestConfigurationFiles(JSON.stringify({ [ChatConfiguration.ChatViewSessionsOrientation]: orientation, [AGENT_SESSIONS_PRESENTATION_SETTING]: presentation }));
			using configuration = new WorkbenchConfigurationService({ files });
			await configuration.reloadConfiguration();
			assert.equal(configuration.getValue(ChatConfiguration.ChatViewSessionsOrientation), orientation);
			assert.equal(configuration.getValue(AGENT_SESSIONS_PRESENTATION_SETTING), presentation ?? AgentSessionsPresentation.List);
			const snapshot = await configuration.read();
			assert.equal(JSON.parse(snapshot.source)[ChatConfiguration.ChatViewSessionsOrientation], orientation);
			await configuration.reloadConfiguration();
			assert.equal((await configuration.read()).source, snapshot.source);
		}
	}
});

for (const text of ['', 'Private request for A']) {
	for (const aba of [false, true]) {
		test(`composer navigation cancels held file ${text ? 'with text' : 'only'} across ${aba ? 'A-B-A' : 'A-B'} and preserves the new draft`, async () => {
			const fixture = await createNavigationInputPane();
			using resources = fixture.resources;
			const { dom, fake, pane, sessions, chatPane, input } = fixture;
			const reads: (() => void)[] = [];
			const Reader = dom.window.FileReader;
			using globals = installEditorTestGlobals({
				FileReader: class extends Reader {
					override readAsArrayBuffer(blob: Blob): void { reads.push(() => super.readAsArrayBuffer(blob)); }
				}
			});
			const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
			Object.defineProperty(paste, 'clipboardData', { value: { files: [new dom.window.File(['Private contents for A'], 'private-A.txt', { type: 'text/plain' })] } });
			input.dispatchEvent(paste);
			assert.equal(paste.defaultPrevented, true);
			await waitFor(() => reads.length === 1);
			const previous = pane.acceptInput(text).then(() => undefined, error => { assert.ok(isCancellationError(error)); });
			sessions.selectThread('session-1', 'thread-2');
			await nextTask();
			if (aba) { sessions.selectThread('session-1', 'thread-1'); await nextTask(); }
			assert.strictEqual(pane.element.querySelector('.ash-chat-pane-host .ash-chat'), chatPane);
			assert.equal(chatPane.hidden, false);
			const selected = aba ? 'thread-1' : 'thread-2';
			assert.equal(chatPane.dataset.threadId, selected);
			const newDraft = `Current draft for ${selected}`;
			typeChatText(dom.window, input, newDraft);
			for (const read of reads.splice(0)) read();
			await previous;
			assert.equal(fake.turnStartRequests.length, 0);
			assert.equal(input.value, newDraft);
			assert.equal(chatPane.querySelectorAll('.ash-chat-input-attachment-item').length, 0);
			await pane.acceptInput();
			assert.equal(fake.turnStartRequests.length, 1);
			assert.equal(fake.turnStartRequests[0]!.threadId, selected);
			assert.deepEqual(fake.turnStartRequests[0]!.input, [{ type: 'text', text: newDraft }]);
		});
	}
}

test('Stop cancels a queue request still resolving an attachment and keeps the next draft', async () => {
	const fixture = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined, subscribe: async () => runningNavigationSnapshot() });
	using resources = fixture.resources;
	const { fake, inputServices, chatPane, dom, input } = fixture;
	const widget = inputServices.get(IChatWidgetService).getAllWidgets().find(candidate => candidate.domNode === chatPane);
	assert.ok(widget instanceof ChatWidget);
	await waitFor(() => widget.model.inputState.canInterrupt);
	const reading = new DeferredPromise<void>();
	const source = new DeferredPromise<{ name: string; content: string; }>();
	typeChatText(dom.window, input, 'Queue with snapshot');
	widget.addContext({
		id: 'working', kind: 'file', name: 'working.txt', resolve: async () => {
			await reading.complete();
			return source.p;
		}
	});
	const sending = assert.rejects(widget.acceptInput(undefined, { queue: ChatRequestQueueKind.Queued }), isCancellationError);
	await reading.p;
	typeChatText(dom.window, input, 'New draft');
	assert.equal(widget.cancelTranscriptProgress(), true);
	await sending;
	await source.complete({ name: 'working.txt', content: 'Late result' });
	await nextTask();
	assert.deepEqual(fake.queuedRequests, []);
	assert.deepEqual(fake.turnStartRequests, []);
	assert.equal(input.value, 'New draft');
});

test('composer navigation stable A sends held file context exactly once', async () => {
	const fixture = await createNavigationInputPane();
	using resources = fixture.resources;
	const { dom, fake, pane, input, chatPane } = fixture;
	const reads: (() => void)[] = [];
	const Reader = dom.window.FileReader;
	using globals = installEditorTestGlobals({
		FileReader: class extends Reader {
			override readAsArrayBuffer(blob: Blob): void { reads.push(() => super.readAsArrayBuffer(blob)); }
		}
	});
	const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
	Object.defineProperty(paste, 'clipboardData', { value: { files: [new dom.window.File(['Stable A contents'], 'stable-A.txt', { type: 'text/plain' })] } });
	input.dispatchEvent(paste);
	await waitFor(() => reads.length === 1);
	const sending = pane.acceptInput('Stable A request');
	assert.equal(fake.turnStartRequests.length, 0);
	for (const read of reads.splice(0)) read();
	await sending;
	assert.equal(fake.turnStartRequests.length, 1);
	assert.equal(fake.turnStartRequests[0]!.threadId, 'thread-1');
	assert.deepEqual(fake.turnStartRequests[0]!.input, [
		{ type: 'text', text: 'Stable A request ' },
		{ type: 'context', name: 'stable-A.txt', content: 'Stable A contents' },
	]);
	assert.equal(input.value, '');
	assert.equal(chatPane.querySelectorAll('.ash-chat-input-attachment-item').length, 0);
});

test('composer navigation keeps the first untitled materialization in the same input lifetime', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domLifetime = toDisposable(() => dom.window.close());
	using contextView = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({ createSession: session('session-1', undefined, 'First request'), createThread: { session: session('session-1', 'thread-1'), threadId: 'thread-1' } });
	using sessions = new SessionsManagementService(fake.api);
	using chat = createChatService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	using commands = new CommandService(new InstantiationService());
	const contextMenus = { showContextMenu: () => { }, hideContextMenu: () => { } } as unknown as IContextMenuService;
	const services = createInputServices(contextView, chat, undefined, contextMenus);
	using widget = services.createInstance(ChatWidget, dom.window.document.body, 'materialization-fixture', model, () => { }, contextMenus, contextView, commands, unavailableAccessibleViewService, notifications, undefined, undefined, undefined, undefined, undefined);
	widget.setVisible(true);
	await model.initialize();
	widget.addContext({ id: 'first-file', kind: 'file', name: 'first.txt', resolve: async () => ({ name: 'first.txt', content: 'First file contents' }) });
	await widget.acceptInput('First request');
	assert.equal(fake.turnStartRequests.length, 1);
	assert.equal(fake.turnStartRequests[0]!.threadId, 'thread-1');
	assert.equal(widget.element.querySelectorAll('.ash-chat-input-attachment-item').length, 0);
	assert.equal(widget.element.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!.value, '');
});

test('composer navigation A-B-A during model initialization cannot dispatch an old A request', async () => {
	const activeSession = copySession(session('session-1', 'thread-1'), { chats: [{ threadId: 'thread-1', origin: { type: 'root' as const }, status: 'active' as const }, { threadId: 'thread-2', origin: { type: 'fork' as const, parentThreadId: 'thread-1', parentSequence: 1 }, status: 'active' as const }] });
	const fake = fakeApi({ sessions: [activeSession], createSession: session('created', 'created-thread') });
	const initial = new DeferredPromise<void>();
	let subscriptions = 0;
	using chat = createChatService({
		...fake.api, thread: {
			...fake.api.thread, subscribe: async ({ threadId }) => {
				if (++subscriptions === 1) await initial.p;
				return { ...navigationThreadSnapshot(threadId), updates: [] };
			}
		}
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await waitFor(() => subscriptions === 1);
	const previous = model.send('Old A request').then(() => undefined, error => { assert.ok(isCancellationError(error)); });
	await model.selectThread({ session: activeSession, threadId: 'thread-2' });
	await model.selectThread({ session: activeSession, threadId: 'thread-1' });
	await initial.complete();
	await previous;
	assert.equal(fake.turnStartRequests.length, 0);
});


for (const aba of [false, true]) {
	test(`composer navigation cancels text-only between input submission and model dispatch across ${aba ? 'A-B-A' : 'A-B'}`, async () => {
		const fixture = await createNavigationInputPane();
		using resources = fixture.resources;
		const { dom, fake, pane, sessions, chatPane, input } = fixture;
		const previous = pane.acceptInput('Private text for A').then(() => undefined, error => { assert.ok(isCancellationError(error)); });
		// Even empty context resolution yields. Navigate before that continuation resumes.
		sessions.selectThread('session-1', 'thread-2');
		if (aba) sessions.selectThread('session-1', 'thread-1');
		typeChatText(dom.window, input, 'Current unsent draft');
		await previous;
		assert.equal(fake.turnStartRequests.length, 0);
		assert.equal(input.value, 'Current unsent draft');
		assert.strictEqual(pane.element.querySelector('.ash-chat-pane-host .ash-chat'), chatPane);
	});
}

test('composer navigation A-B-A after model selection cancels the old request and retains the selection', async () => {
	const activeSession = copySession(session('session-1', 'thread-1'), { chats: [{ threadId: 'thread-1', origin: { type: 'root' as const }, status: 'active' as const }, { threadId: 'thread-2', origin: { type: 'fork' as const, parentThreadId: 'thread-1', parentSequence: 1 }, status: 'active' as const }] });
	const selected = { provider: 'openai', model: 'gpt-6.1-sol' };
	const fake = fakeApi({ sessions: [activeSession], models: [{ model: selected, displayName: 'Navigation model' }] });
	using chat = createChatService({
		...fake.api, thread: { ...fake.api.thread, read: async ({ threadId }) => navigationThreadSnapshot(threadId), subscribe: async ({ threadId }) => ({ ...navigationThreadSnapshot(threadId), updates: [] }) }
	});
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'session', active: { session: activeSession, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	assert.ok(model.inputState.models.some(entry => entry.model.provider === selected.provider && entry.model.model === selected.model));
	await model.selectModel(selected);
	const previous = assert.rejects(model.send('Old A request'), isCancellationError);
	await model.selectThread({ session: activeSession, threadId: 'thread-2' });
	assert.equal(model.selectedModel, undefined);
	await model.selectThread({ session: activeSession, threadId: 'thread-1' });
	await previous;
	assert.equal(fake.turnStartRequests.length, 0);
	assert.deepEqual(model.selectedModel, selected);
});


for (const aba of [false, true]) {
	test(`composer navigation old dispatched failure cannot alter the next pending send across ${aba ? 'A-B-A' : 'A-B'}`, async () => {
		const fixture = await createNavigationInputPane();
		using resources = fixture.resources;
		const { dom, fake, pane, sessions, chatPane, input } = fixture;
		const oldReply = new DeferredPromise<void>();
		const nextReply = new DeferredPromise<void>();
		const oldDispatched = new DeferredPromise<void>();
		const nextDispatched = new DeferredPromise<void>();
		const start = fake.api.turn.start;
		let requests = 0;
		fake.api.turn.start = async params => {
			const result = await start(params);
			if (++requests === 1) { await oldDispatched.complete(); await oldReply.p; }
			else { await nextDispatched.complete(); await nextReply.p; }
			return result;
		};
		const previous = assert.rejects(pane.acceptInput('Already dispatched A'), /Old request failed/u);
		await oldDispatched.p;
		sessions.selectThread('session-1', 'thread-2');
		await nextTask();
		if (aba) { sessions.selectThread('session-1', 'thread-1'); await nextTask(); }
		const next = pane.acceptInput('Next request');
		try {
			await nextDispatched.p;
			typeChatText(dom.window, input, 'Keep my later draft');
			await oldReply.error(new Error('Old request failed'));
			await previous;
			assert.equal(chatPane.querySelector('.ash-chat-transcript-working')?.textContent, 'Working on your request…');
			assert.equal(chatPane.querySelector('.ash-chat-status, .ash-chat-status-summary')?.textContent, '');
			assert.equal(input.value, 'Keep my later draft');
			await pane.acceptInput();
			assert.equal(fake.turnStartRequests.length, 2);
			assert.equal(fake.turnStartRequests[1]!.threadId, aba ? 'thread-1' : 'thread-2');
		} finally {
			await oldReply.error(new Error('Old request failed'));
			await nextReply.complete();
			await Promise.all([previous, next]);
		}
		assert.equal(input.value, 'Keep my later draft');
	});
}

for (const navigate of [false, true]) {
	test(`first materialization adopts its initiating pane after early catalog notification${navigate ? ' unless the user chose the durable pane' : ''}`, async () => {
		const resources = new DisposableStore();
		using lifetime = resources;
		const dom = new JSDOM('<!doctype html><body></body>');
		resources.add(toDisposable(() => dom.window.close()));
		const contextView = resources.add(new BrowserContextViewService(dom.window.document.body));
		const created = session('session-1', 'thread-1', 'Early created Session');
		const fake = fakeApi({ sessions: [], createSession: created });
		const reply = new DeferredPromise<void>();
		const create = fake.api.session.create;
		fake.api.session.create = async params => {
			const result = await create(params);
			fake.emit({ method: 'session/changed', params: { sessionId: created.sessionId, agentTreeChanged: false } });
			await reply.p;
			return result;
		};
		fake.api.session.readCatalog = async () => ({ session: sessionDto(created) });
		fake.api.thread.read = async ({ threadId }) => navigationThreadSnapshot(threadId);
		fake.api.thread.subscribe = async ({ threadId }) => ({ ...navigationThreadSnapshot(threadId), updates: [] });
		const sessions = resources.add(new SessionsManagementService(fake.api));
		await sessions.initialize();
		const contextKeys = resources.add(new ContextKeyService());
		resources.add(new TestViewDescriptorService({ registry: new WorkbenchViewRegistry() }, contextKeys));
		const commands = resources.add(new CommandService(resources.add(new InstantiationService())));
		const menu = new MenuService(commands, contextKeys);
		const contextMenus = { showContextMenu: () => { }, hideContextMenu: () => { } } as unknown as IContextMenuService;
		const chat = resources.add(createChatService(fake.api));
		const pane = resources.add(createSessionChatViewPane(dom.window.document.body, { id: CHAT_VIEW_ID, title: 'Chat' }, chat, sessions,
			menu, contextMenus, contextView, commands, testLayoutService(), unavailableFileService, unavailableAccessibleViewService, notifications,
			createInputServices(contextView, chat, menu, contextMenus), inputResources.add(new WorkbenchConfigurationService()), inputResources.add(createTestStorage()), testLifecycle, unavailableAuxiliaryWindows, contextKeys, emptyEditorGroupsService));
		dom.window.document.body.append(pane.element);
		await nextTask();
		const original = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat')!;
		assert.ok(original);
		let contextResolutions = 0;
		typeChatText(dom.window, original.querySelector<HTMLTextAreaElement>('textarea')!, 'Original first request');
		pane.addContext({ id: 'original-file', kind: 'file', name: 'original.txt', resolve: async () => { contextResolutions++; return { name: 'original.txt', content: 'Original request context' }; } });
		const sending = pane.acceptInput().then(() => undefined, error => {
			if (!navigate) throw error;
			assert.ok(isCancellationError(error));
		});
		await waitFor(() => sessions.sessions.some(session => session.sessionId === created.sessionId));
		assert.equal(pane.element.querySelectorAll('.ash-chat-pane-host .ash-chat').length, 1);
		let target = original;
		if (navigate) {
			sessions.selectThread(created.sessionId, 'thread-1');
			await nextTask();
			target = pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat:not([hidden])')!;
			assert.notStrictEqual(target, original);
			const input = target.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!;
			input.value = 'Keep my chosen durable draft';
			input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		}
		await reply.complete();
		await sending;
		await nextTask();
		assert.strictEqual(pane.element.querySelector('.ash-chat-pane-host .ash-chat:not([hidden])'), target);
		assert.equal(target.hidden, false);
		if (navigate) {
			assert.equal(fake.turnStartRequests.length, 0);
			assert.equal(target.querySelector<HTMLTextAreaElement>('.ash-chat-textarea-input')!.value, 'Keep my chosen durable draft');
		} else {
			assert.equal(fake.turnStartRequests.length, 1);
			assert.equal(fake.turnStartRequests[0]!.threadId, 'thread-1');
			assert.equal(contextResolutions, 1);
			assert.deepEqual(fake.turnStartRequests[0]!.input, [
				{ type: 'text', text: 'Original first request ' },
				{ type: 'context', name: 'original.txt', content: 'Original request context' },
			]);
			assert.equal(original.querySelectorAll('.ash-chat-input-attachment-item').length, 0);
		}
	});
}


test('Cowork consumes rich tool evidence from its actual scoped transcript and cancels superseded input', async () => {
	const base = thread('Existing answer');
	const turn = base.turns[0]!;
	const durable = session('session-1', 'thread-1');
	let current: Thread = {
		...base, turns: [
			{
				...turn, turnId: 'first', items: [
					{ type: 'toolCall', itemId: 'call-first', turnId: 'first', toolCallId: 'reused', name: 'shell', argumentsJson: '{}' },
					{ type: 'toolResult', itemId: 'result-first', turnId: 'first', toolCallId: 'reused', text: 'first result', isError: false, content: [{ type: 'imageAttachment', detail: 'auto', attachment: { contentDigest: 'sha256:image', mediaType: 'png', encodedBytes: 4, width: 2, height: 1 } }] },
				]
			},
			{ ...turn, turnId: 'second', items: [{ type: 'toolCall', itemId: 'call-second', turnId: 'second', toolCallId: 'reused', name: 'shell', argumentsJson: '{}' }] },
		]
	};
	const fake = fakeApi({ sessions: [durable], thread: () => current });
	using chat = createChatService(fake.api);
	using sessions = new SessionsManagementService(fake.api);
	using contextView = new BrowserContextViewService(document.body);
	using services = createInputServices(contextView, chat);
	using preferences = services.createInstance(NativeChatModelPreferencesService);
	services.registerInstance(INativeChatModelPreferences, preferences);
	using model = createSessionAshChatModel(services, chat, { kind: 'session', active: { session: durable, threadId: 'thread-1' } }, sessions);
	await model.initialize();
	assert.equal(model.items.length, 2);
	assert.equal(model.items[0]!.toolInvocation?.result?.itemId, 'result-first');
	assert.deepEqual(model.items[0]!.attachmentSource, { sessionId: 'session-1', threadId: 'thread-1', itemId: 'result-first', kind: 'toolResult' });
	assert.equal(model.items[0]!.toolInvocation?.result?.content?.[0]?.type, 'imageAttachment');
	const stopped = model.items[1]!.toolInvocation!;
	assert.equal(stopped.result, undefined);
	assert.equal(stopped.stopped, true);
	let changes = 0;
	using listener = model.onDidChangeComposer(() => changes++);
	const generation = model.composerGeneration;
	const sending = model.send('Old source request');
	const rejected = assert.rejects(sending, isCancellationError);
	current = { ...current, threadId: 'child' };
	await model.selectThread({ session: durable, threadId: 'child' });
	await rejected;
	assert.equal(changes, 1);
	assert.equal(model.composerGeneration, generation + 1);
	assert.equal(fake.turnStartRequests.length, 0);
	await model.selectThread({ session: durable, threadId: 'child' });
	assert.equal(changes, 1);
});


test('The original draft codec preserves terminal snapshots and rejects malformed stored geometry', () => {
	using storage = createTestStorage();
	const draft = { text: 'Check this output', contexts: [{ id: 'terminal:saved', kind: 'terminal', name: 'Saved terminal', content: 'Context', resource: 'internal://terminal?id=saved', terminalSnapshot: { text: 'Saved output', columns: 80 } }] };
	writeNewChatDraftState(storage, draft, 'thread');
	assert.deepEqual(readNewChatDraftState(storage, 'thread'), draft);
	const record = JSON.parse(storage.get('sessions.inputDraft:thread', StorageScope.WORKSPACE)!);
	storage.store(`sessions.inputDraftAttachments:thread:${record.attachments}`, JSON.stringify([{ ...draft.contexts[0], terminalSnapshot: { text: 'Saved output', columns: 0 } }]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.throws(() => readNewChatDraftState(storage, 'thread'), /Invalid terminal snapshot/);
});

for (const locale of ['en', 'zh-CN']) {
	test(`AI preference blocks Chat input without losing its draft or contexts in ${locale}`, async () => {
		initializeTestLocalization(locale);
		try {
			const fixture = await createNavigationInputPane();
			using resources = fixture.resources;
			const { configuration, input, pane, fake, dom, chatPane } = fixture;
			typeChatText(dom.window, input, 'Keep this AI-disabled draft');
			pane.addContext({ id: 'ai-file', kind: 'file', name: 'fixture.txt', resolve: async () => ({ name: 'fixture.txt', content: 'Synthetic context' }) });
			const originalDraft = input.value;
			await configuration.updateValue(ChatAIDisabledSettingId, true);
			assert.match(chatPane.querySelector('.ash-chat-status, .ash-chat-status-summary')!.textContent!, locale === 'en' ? /AI features are disabled/u : /AI 功能已禁用/u);
			await pane.acceptInput();
			assert.equal(fake.turnStartRequests.length, 0);
			assert.equal(input.value, originalDraft);
			assert.deepEqual((await pane.captureActiveDraft())?.draft.contexts?.map(context => context.name), ['fixture.txt']);
			await configuration.updateValue(ChatAIDisabledSettingId, false);
			await pane.acceptInput();
			assert.equal(fake.turnStartRequests.length, 1);
			assert.deepEqual(fake.turnStartRequests[0]!.input, [{ type: 'text', text: 'Keep this AI-disabled draft ' }, { type: 'context', name: 'fixture.txt', content: 'Synthetic context' }]);
		} finally { resetNlsResolver(); }
	});
}

test('AI preference blocks direct dispatch while history and interrupt remain usable', async () => {
	const fake = fakeApi();
	using configuration = new WorkbenchConfigurationService();
	using services = new InstantiationService();
	registerChatBackend(services, fake.api, undefined, configuration);
	using chat = services.createInstance(ChatService);
	const options = { sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'Synthetic request' };
	await configuration.updateValue(ChatAIDisabledSettingId, true);
	for (const request of [
		() => chat.startTurn(options), () => chat.queueTurn(options), () => chat.steerTurn({ ...options, turnId: 'turn-1' }),
		() => chat.consultAdvisor({ ...options, question: 'Synthetic question' }), () => chat.compactContext(options),
		() => chat.startReview({ ...options, target: { type: 'uncommittedChanges' } }),
		() => chat.generateTurnChangeMessage('session-1', 'thread-1', 'change-1', 1),
	]) await assert.rejects(request(), /AI features are disabled/);
	assert.equal(fake.turnStartRequests.length + fake.queuedRequests.length + fake.turnSteerRequests.length + fake.consultRequests.length + fake.turnCompactRequests.length, 0);
	await chat.readThread('session-1', 'thread-1');
	await chat.interruptTurn({ ...options, turnId: 'turn-1' });
	await configuration.updateValue(ChatAIDisabledSettingId, false);
	await chat.startTurn(options);
	assert.equal(fake.turnStartRequests.length, 1);
});

test('AI preference prevents an Untitled Chat from materializing and follows JSONC reload without changing execution defaults', async () => {
	const fake = fakeApi({ createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }) });
	using configuration = new WorkbenchConfigurationService({ source: '{\n // Keep this comment\n "chat.disableAIFeatures": true,\n "chat.input.fontSize": 17,\n}' });
	using chat = createChatService(fake.api, configuration);
	using sessions = new SessionsManagementService(fake.api);
	using model = createWidgetModel(chat, { kind: 'untitled', session: sessions.createNewSession().composer! }, sessions);
	await model.initialize();
	assert.equal(model.inputState.aiDisabled, true);
	await assert.rejects(model.send('Preserved draft'), /AI features are disabled/);
	await assert.rejects(model.prepareConversation(), /AI features are disabled/);
	assert.equal(fake.createSessionRequests.length, 0);
	await assert.rejects(configuration.updateValue(ChatAIDisabledSettingId, 'true'), /boolean/);
	assert.equal(model.inputState.aiDisabled, true);
	const saved = await configuration.read();
	await configuration.write(saved.source.replace('true', 'false'), saved.revision);
	assert.equal(model.inputState.aiDisabled, false);
	assert.equal(configuration.getValue('chat.input.fontSize'), 17);
	assert.match((await configuration.read()).source, /Keep this comment/);
	assert.equal(model.inputState.approvalMode, 'manual');
	await model.send('Preserved draft');
	assert.equal(fake.createSessionRequests.length, 1);
	assert.equal(fake.turnStartRequests.length, 1);
});

test('Chat configuration contribution hides the registered Code view and commands and releases its listener', async () => {
	using configuration = new WorkbenchConfigurationService();
	using contexts = new ContextKeyService();
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextKeyService, contexts);
	using descriptors = new TestViewDescriptorService({}, contexts);
	const view = descriptors.getViewContainerModel(CHAT_VIEW_CONTAINER_ID);
	services.registerSingleton(IChatEntitlementService, () => services.createInstance(getSingletonServiceDescriptors().find(([id]) => id === IChatEntitlementService)![1]));
	const host = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.chatSetup']);
	try {
		host.advance(WorkbenchPhase.BlockStartup);
		assert.equal(contexts.getValue(ChatContextKeys.enabled.key), true);
		assert.equal(view.activeViewDescriptors.some(view => view.id === CHAT_VIEW_ID), true);
		await configuration.updateValue(ChatAIDisabledSettingId, true);
		assert.equal(view.activeViewDescriptors.length, 0);
		using commands = new CommandService(services);
		assert.equal(await commands.executeCommand(NEW_CHAT_COMMAND_ID), false, 'Disabled direct calls need no Session service and cannot create a draft');
		await configuration.updateValue(ChatAIDisabledSettingId, false);
		assert.equal(view.activeViewDescriptors.some(view => view.id === CHAT_VIEW_ID), true);
	} finally { host.dispose(); }
	assert.equal(contexts.getValue(ChatContextKeys.enabled.key), false);
	await configuration.updateValue(ChatAIDisabledSettingId, true);
	await configuration.updateValue(ChatAIDisabledSettingId, false);
	assert.equal(contexts.getValue(ChatContextKeys.enabled.key), false, 'Disposed contribution no longer mirrors settings');
});

for (const kind of ['Chat', 'Cowork']) {
	test(`${kind} model observes the canonical AI preference before materializing an untitled conversation`, async () => {
		const fake = fakeApi({ createSession: session('created', 'created-thread'), thread: () => ({ ...thread(), threadId: 'created-thread' }) });
		using configuration = new WorkbenchConfigurationService();
		using chat = createChatService(fake.api, configuration);
		const submissions: IChatRequestSubmittedEvent[] = [];
		using submitted = chat.onDidSubmitRequest(event => submissions.push(event));
		using sessions = new SessionsManagementService(fake.api);
		using services = new InstantiationService();
		using commands = new CommandService(services);
		services.registerInstance(ICommandService, commands);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => [] });
		services.registerInstance(IAppServerSkillApi, fake.api.skills);
		services.registerInstance(ILanguageModelsService, modelsFor(chat));
		services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'readOnly', commandNetworkAccess: 'denied' } }), configure: async () => { } });
		services.registerInstance(IConfigurationService, configuration);
		using storage = createTestStorage();
		services.registerInstance(IStorageService, storage);
		using preferences = services.createInstance(NativeChatModelPreferencesService);
		services.registerInstance(INativeChatModelPreferences, preferences);
		const selection = { kind: 'untitled' as const, session: sessions.createNewSession().composer! };
		services.registerInstance(IContextKeyService, inputResources.add(new ContextKeyService()));
		services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
		if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
		services.registerInstance(IChatService, chat);
		services.registerInstance(ISessionsManagementService, sessions);
		using model = kind === 'Chat' ? services.createInstance(ChatWidgetModel, { selection }) : createSessionAshChatModel(services, chat, selection, sessions);
		await model.initialize();
		await configuration.updateValue(ChatAIDisabledSettingId, true);
		assert.equal(model.inputState.aiDisabled, true);
		assert.equal(model.inputState.inputBlocked, true);
		await assert.rejects(model.prepareConversation(), /AI features are disabled/);
		await assert.rejects(model.send('Synthetic draft'), /AI features are disabled/);
		if (model instanceof ChatWidgetModel) { await assert.rejects(model.executeServerCommand('compact', ''), /AI features are disabled/); }
		else { assert.equal('executeServerCommand' in model, false); }
		assert.equal(fake.createSessionRequests.length, 0);
		assert.deepEqual(submissions, []);
		await configuration.updateValue(ChatAIDisabledSettingId, false);
		assert.equal(model.inputState.inputBlocked, false);
		await model.send('Synthetic draft');
		assert.equal(fake.createSessionRequests.length, 1);
		assert.equal(fake.turnStartRequests.length, 1);
		assert.deepEqual(submissions, [{ sessionId: 'created', threadId: 'created-thread', isNewSession: true, isNewChat: true, queryLength: 'Synthetic draft'.length, requestSequence: 1 }]);
	});
}

test('Chat review reports only accepted reviewer submissions', async () => {
	const fake = fakeApi();
	const requests: SessionOperationInput<'startReview'>[] = [];
	let reject = false;
	using chat = createChatService({
		...fake.api, turn: {
			...fake.api.turn, startReview: async params => {
				if (reject) throw new Error('Controlled rejected review');
				requests.push(params);
				return { turnId: 'review-turn', sequence: 2 };
			}
		}
	});
	const submissions: unknown[] = [];
	using listener = chat.onDidSubmitRequest(value => submissions.push(value));
	const options = { sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, target: { type: 'stagedChanges' as const } };
	await chat.startReview(options);
	assert.deepEqual(requests.map(({ commandId, ...request }) => { assert.ok(commandId); return request; }), [options]);
	assert.deepEqual(submissions, [{ sessionId: 'session-1', threadId: 'thread-1', isNewSession: true, isNewChat: true, requestSequence: 1 }]);
	reject = true;
	await assert.rejects(chat.startReview(options), /Controlled rejected review/);
	assert.equal(submissions.length, 1);
});

test('accepted requests expose only query length and attachment counts to listeners', async () => {
	const fake = fakeApi();
	using chat = createChatService(fake.api);
	const submissions: IChatRequestSubmittedEvent[] = [];
	using listener = chat.onDidSubmitRequest(event => submissions.push(event));
	await chat.startTurn({
		sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'private',
		contexts: [
			{ name: 'photo', content: 'https://private.example/photo', kind: 'image' },
			{ name: 'file', content: '', localAttachment: { kind: 'file', uri: 'file:///private/file' } },
			{ name: 'tools', content: '[]', kind: 'toolSelection' },
		],
	});
	assert.deepEqual(submissions, [{
		sessionId: 'session-1', threadId: 'thread-1', requestSequence: 1, isNewSession: false, isNewChat: false,
		queryLength: 7, attachmentCounts: { image: 1, file: 1 },
	}]);
});

test('Chat accepted-request notifications follow backend success and exclude rejected or retired dispatches', async () => {
	const fake = fakeApi();
	const accepted = new DeferredPromise<Awaited<ReturnType<typeof fake.api.turn.start>>>();
	let reject = false;
	using chat = createChatService({ ...fake.api, turn: { ...fake.api.turn, start: async () => { if (reject) throw new Error('Controlled rejected submission'); return accepted.p; } } });
	const submissions: IChatRequestSubmittedEvent[] = [];
	using listener = chat.onDidSubmitRequest(event => submissions.push(event));
	const options = { sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: 'Synthetic request', isNewSession: true };
	const starting = chat.startTurn(options);
	assert.equal(submissions.length, 0);
	await accepted.complete({ turnId: 'turn-1', sequence: 2 });
	await starting;
	await chat.queueTurn(options);
	await chat.steerTurn({ ...options, turnId: 'turn-1' });
	assert.deepEqual([...submissions], [
		{ sessionId: 'session-1', threadId: 'thread-1', isNewSession: true, isNewChat: true, queryLength: options.text.length, requestSequence: 1 },
		{ sessionId: 'session-1', threadId: 'thread-1', isNewSession: false, isNewChat: false, queryLength: options.text.length, requestSequence: 1 },
		{ sessionId: 'session-1', threadId: 'thread-1', isNewSession: false, isNewChat: false, queryLength: options.text.length, requestSequence: 1 },
	]);
	reject = true;
	await assert.rejects(chat.startTurn(options), /Controlled rejected submission/);
	await chat.consultAdvisor({ ...options, question: 'Synthetic consultation' });
	assert.deepEqual(submissions.at(-1), { sessionId: 'session-1', threadId: 'thread-1', isNewSession: true, isNewChat: true, queryLength: 'Synthetic consultation'.length, requestSequence: 1 });
	assert.equal(submissions.length, 4);
	const retiring = new DeferredPromise<Awaited<ReturnType<typeof fake.api.turn.start>>>();
	using retired = createChatService({ ...fake.api, turn: { ...fake.api.turn, start: () => retiring.p } });
	using retiredListener = retired.onDidSubmitRequest(event => submissions.push(event));
	const pending = retired.startTurn(options);
	fake.emitReady();
	await retiring.complete({ turnId: 'old-turn', sequence: 2 });
	await pending;
	assert.equal(submissions.length, 4);
});


test('first send leaves automatic naming to the backend and manual rename errors propagate', async () => {
	const fake = fakeApi();
	const names: Parameters<import('../../../platform/agentHost/common/agentService.js').IAgentThreadService['rename']>[0][] = [];
	fake.api.thread.rename = params => { names.push(params); throw new Error('Synthetic naming failure'); };
	using service = createChatService(fake.api);
	await service.startTurn({ sessionId: 'session-1', threadId: 'thread-1', expectedSequence: 1, text: '  修复  parser\nnow ', isNewSession: true });
	await Promise.resolve();
	assert.equal(fake.turnStartRequests.length, 1);
	assert.deepEqual(names, []);
	await assert.rejects(service.renameThread('session-1', 'thread-2', 'Manual branch name'), /Synthetic naming failure/);
	assert.deepEqual(names.map(({ threadId, title, source }) => ({ threadId, title, source })), [{ threadId: 'thread-2', title: 'Manual branch name', source: 'manual' }]);
});


test('IDE item organization retains the background composer and never submits its draft', async () => {
	const f = await createNavigationInputPane();
	using resources = f.resources;
	f.commandServices.registerInstance(ISessionsManagementService, f.sessions);
	f.commandServices.registerInstance(IStorageService, f.storage);
	const draft = f.sessions.createNewSession('Organize before sending').composer!;
	await nextTask();
	const original = f.pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat:not([hidden])')!;
	typeChatText(f.dom.window, original.querySelector<HTMLTextAreaElement>('textarea')!, 'Retained unsent text');
	f.pane.addContext({ id: 'file', kind: 'file', name: 'unsent.txt', resolve: async () => ({ name: 'unsent.txt', content: 'Retained attachment' }) });
	const originalInput = original.querySelector<HTMLTextAreaElement>('textarea')!.value;
	const originalDraft = (await f.pane.captureActiveDraft())!.draft;
	f.sessions.selectThread('session-1', 'thread-1');
	await nextTask();
	const actionsDescriptor = getSingletonServiceDescriptors().find(([id]) => id === IAgentSessionActionsService)![1];
	f.commandServices.registerSingleton(ISessionsListModelService, () => f.commandServices.createInstance(SessionsListModelService));
	f.commandServices.registerSingleton(ISessionSectionOrderService, () => f.commandServices.createInstance(SessionSectionOrderService));
	f.commandServices.registerSingleton(ISessionGroupsService, () => f.commandServices.createInstance(SessionGroupsService));
	f.commandServices.registerSingleton(IAgentSessionActionsService, () => f.commandServices.createInstance(actionsDescriptor));
	f.commandServices.registerInstance(ISessionProviderScopeService, { _serviceBrand: undefined } as ISessionProviderScopeService);
	registerTestEditorWindowNavigation(f.commandServices, f.hosts);
	await f.commands.executeCommand('sessions.list.togglePin', { untitledSessionId: draft.untitledSessionId });
	await nextTask();
	assert.equal(f.sessions.active?.session.sessionId, 'session-1');
	assert.equal(f.pane.element.querySelectorAll('.ash-chat-pane-host .ash-chat').length, 2);
	assert.ok(original.isConnected);
	assert.equal(original.querySelector<HTMLTextAreaElement>('textarea')!.value, originalInput);
	assert.equal(f.fake.turnStartRequests.length, 0);
	assert.equal(f.storage.getBoolean('sessions.list.pinned.created', StorageScope.PROFILE, false), true);
	f.sessions.selectThread('created', 'created-thread');
	await nextTask();
	assert.deepEqual((await f.pane.captureActiveDraft())!.draft, originalDraft);
	await f.pane.openInNewWindow({ kind: 'untitled', session: draft });
	const popup = f.auxiliaryWindows.windows[0]!;
	assert.equal(popup.container.querySelector('.ash-chat'), original);
	assert.equal(popup.window.document.title, f.sessions.active!.session.title.get());
	assert.deepEqual((await f.pane.captureActiveDraft())!.draft, originalDraft);
	popup.window.close();
	assert.equal(f.pane.element.querySelector('.ash-chat-pane-host .ash-chat:not([hidden])'), original);
});

test('IDE background item retains its composer in one light Agent auxiliary window and returns without sending', async () => {
	const f = await createNavigationInputPane();
	using resources = f.resources;
	const draft = f.sessions.createNewSession('Open this draft').composer!;
	await nextTask();
	const draftPane = f.pane.element.querySelector<HTMLElement>('.ash-chat-pane-host .ash-chat:not([hidden])')!;
	const draftInput = draftPane.querySelector<HTMLTextAreaElement>('textarea')!;
	typeChatText(f.dom.window, draftInput, 'Background draft');
	f.pane.addContext({ id: 'popup-file', kind: 'file', name: 'unsent.txt', resolve: async () => ({ name: 'unsent.txt', content: 'Retained attachment' }) });
	const originalDraft = (await f.pane.captureActiveDraft())!.draft;
	f.sessions.selectThread('session-1', 'thread-1');
	await nextTask();
	typeChatText(f.dom.window, f.input, 'Foreground stays');
	f.commands.executeCommand = async () => { throw new Error('Auxiliary windows must not dispatch the full Agent main-window command'); };
	const ready = new DeferredPromise<void>();
	f.auxiliaryWindows.opening = ready.p;
	let menu: import('../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
	f.contextMenus.showContextMenu = value => { menu = value as import('../../../base/browser/contextmenu.js').IContextMenuDelegate; };
	f.pane.toggleSessionsSidebar();
	const tree = await waitForSessionsTree(f.pane);
	tree.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
	tree.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
	tree.dispatchEvent(new f.dom.window.KeyboardEvent('keyup', { key: 'F10', shiftKey: true, bubbles: true }));
	const opening = menu!.getActions().find(action => action.id === 'sessions.openInNewWindow')!.run();
	menu!.onHide?.(false);
	const duplicate = f.pane.openInNewWindow({ kind: 'untitled', session: draft });
	await ready.complete(); await Promise.all([opening, duplicate]);
	assert.equal(f.auxiliaryWindows.openCount, 1);
	const popup = f.auxiliaryWindows.windows[0]!;
	assert.ok(popup.container.classList.contains('ash-chat-auxiliary-window'));
	assert.equal(f.chatWindows.getWindow(popup.id)?.windowId, popup.id);
	assert.equal(popup.container.querySelector('.ash-chat'), draftPane);
	assert.equal(popup.container.querySelector('textarea'), draftInput);
	assert.equal(draftInput.value, originalDraft.text);
	assert.equal(f.sessions.active?.session.sessionId, 'session-1');
	assert.equal(draftPane.hidden, false);
	assert.equal(f.pane.element.querySelector<HTMLElement>('.ash-chat-detached-chat')!.closest<HTMLElement>('[role=tabpanel]')!.hidden, true);
	const focusCount = popup.focusCount;
	await f.pane.openInNewWindow({ kind: 'untitled', session: draft });
	assert.equal(f.auxiliaryWindows.openCount, 1);
	assert.ok(popup.focusCount > focusCount);
	f.sessions.createNewSession('Another conversation');
	assert.equal(popup.container.querySelector('.ash-chat'), draftPane);
	assert.equal(draftPane.hidden, false);
	typeChatText(popup.dom.window, draftInput, originalDraft.text + ' Edited in popup');
	popup.container.querySelector<HTMLButtonElement>('[aria-label="Return to main window"]')!.click();
	await waitFor(() => f.chatWindows.getWindow(popup.id) === undefined);
	assert.equal(f.chatWindows.getWindow(popup.id), undefined);
	assert.equal(f.sessions.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
	assert.equal(f.pane.element.querySelector('.ash-chat-pane-host .ash-chat:not([hidden])'), draftPane);
	assert.equal(draftInput.value, originalDraft.text + ' Edited in popup');
	assert.deepEqual((await f.pane.captureActiveDraft())!.draft.contexts, originalDraft.contexts);
	assert.equal(f.pane.element.querySelector('.ash-chat-detached-chat'), null);
	assert.equal(f.input.value, 'Foreground stays');
	assert.equal(f.fake.createSessionRequests.length, 0);
	assert.equal(f.fake.turnStartRequests.length, 0);
});

for (const locale of ['en', 'zh-CN']) for (const state of ['pagination', 'paginationRetry', 'recovery'] as const) for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	test(`Chat history ${state} ${type} follows its target across auxiliary documents in ${locale}`, async () => {
		initializeTestLocalization(locale);
		try {
			let subscriptions = 0;
			let recovered = false;
			const fixture = await createNavigationInputPane('{}', undefined, {
				_serviceBrand: undefined,
				subscribe: async ({ threadId }) => {
					if (++subscriptions === 1 && state === 'recovery') {
						throw new Error('Synthetic initial history failure');
					}
					return { ...navigationThreadSnapshot(threadId), updates: [], history: { hasOlderTurns: true, oldestTurnId: 'boundary' } };
				},
				read: async ({ threadId }) => {
					if (!recovered) {
						throw new Error('Synthetic earlier history failure');
					}
					return navigationThreadSnapshot(threadId);
				},
			});
			using resources = fixture.resources;
			const { pane, chatPane, input, dom } = fixture;
			const status = chatPane.querySelector<HTMLElement>(state === 'recovery' ? '.ash-chat-history-status' : '.ash-chat-history-pagination')!;
			await waitFor(() => !status.hidden);
			const button = status.querySelector<HTMLButtonElement>('button')!;
			if (state === 'paginationRetry') {
				button.click();
				await waitFor(() => status.textContent!.includes('Synthetic earlier history failure'));
			}
			await pane.openInNewWindow();
			const popup = fixture.auxiliaryWindows.windows[0]!;
			assert.equal(chatPane.ownerDocument, popup.window.document);
			assert.notEqual(chatPane.ownerDocument, dom.window.document);

			// Another document retains a history button as its active element. Only
			// the registry's requested target may select a provider or receive focus.
			const peer = await createNavigationInputPane('{}', undefined, { _serviceBrand: undefined, subscribe: async () => { throw new Error('Other window history'); } });
			using peerResources = peer.resources;
			const peerStatus = peer.chatPane.querySelector<HTMLElement>('.ash-chat-history-status')!;
			await waitFor(() => !peerStatus.hidden);
			const peerButton = peerStatus.querySelector<HTMLButtonElement>('button')!;
			peerButton.focus();
			button.focus();
			const implementations = AccessibleViewRegistry.getImplementations().filter(provider => provider.type === type && provider.name.startsWith('chatHistory-'));
			const providers = implementations.map(provider => provider.getProvider({} as ServicesAccessor, button)).filter(provider => provider !== undefined);
			assert.equal(providers.length, 1);
			using provider = providers[0]!;
			if (state === 'recovery') {
				assert.match(provider.provideContent(), locale === 'en' ? /Retry loading session/u : /重新加载会话/u);
			} else {
				assert.match(provider.provideContent(), locale === 'en' ? /earlier messages/u : /更早的消息/u);
			}
			const reader = popup.window.document.createElement('textarea');
			popup.container.append(reader);
			reader.focus();
			provider.dispose();
			assert.equal(popup.window.document.activeElement, button);
			assert.equal(peer.dom.window.document.activeElement, peerButton);
			const fallback = implementations.map(implementation => implementation.getProvider({} as ServicesAccessor)).filter(candidate => candidate !== undefined);
			assert.equal(fallback.length, 2);
			fallback.forEach(candidate => candidate.dispose());

			popup.window.close();
			assert.equal(chatPane.ownerDocument, dom.window.document);
			button.focus();
			const returned = implementations.map(implementation => implementation.getProvider({} as ServicesAccessor, button)).filter(candidate => candidate !== undefined);
			assert.equal(returned.length, 1);
			using returnedProvider = returned[0]!;
			const returnedReader = dom.window.document.createElement('textarea');
			dom.window.document.body.append(returnedReader);
			returnedReader.focus();
			returnedProvider.dispose();
			assert.equal(dom.window.document.activeElement, button);
			using recoveringProvider = implementations.map(implementation => implementation.getProvider({} as ServicesAccessor, button)).find(candidate => candidate !== undefined)!;
			recovered = true;
			button.click();
			await waitFor(() => status.hidden === true);
			returnedReader.focus();
			recoveringProvider.dispose();
			assert.equal(dom.window.document.activeElement, input);
			assert.equal(peer.dom.window.document.activeElement, peerButton);
			assert.equal(fixture.fake.turnStartRequests.length, 0);
		} finally { resetNlsResolver(); }
	});
}

test('IDE auxiliary opening closes a late window when its owning chat is disposed', async () => {
	const f = await createNavigationInputPane();
	using resources = f.resources;
	const ready = new DeferredPromise<void>();
	f.auxiliaryWindows.opening = ready.p;
	const opening = f.pane.openInNewWindow();
	f.pane.dispose();
	await ready.complete(); await opening;
	assert.equal(f.auxiliaryWindows.windows[0]!.isDisposed, true);
	assert.equal(f.fake.turnStartRequests.length, 0);
});

for (const close of ['discard', 'dispose'] as const) test(`IDE auxiliary window closes when its owner is ${close === 'discard' ? 'discarded' : 'disposed'}`, async () => {
	const f = await createNavigationInputPane();
	using resources = f.resources;
	const draft = f.sessions.createNewSession('Owned popup').composer!;
	await f.pane.openInNewWindow();
	const popup = f.auxiliaryWindows.windows[0]!;
	assert.equal(popup.isDisposed, false);
	if (close === 'discard') f.sessions.discardUntitledSession(draft.untitledSessionId);
	else f.pane.dispose();
	await waitFor(() => popup.isDisposed);
	assert.equal(popup.isDisposed, true);
	assert.equal(f.fake.createSessionRequests.length, 0);
	assert.equal(f.fake.turnStartRequests.length, 0);
});


for (const [message, expected] of [
	['Review this change', '/plan Review this change'],
	['/ask Why does this fail?', '/ask Why does this fail?'],
] as const) test(`IDE Plan mode sends the first message as ${expected}`, async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using environment = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	using contextView = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({ sessions: [], createSession: session('session-1', 'thread-1'), thread: () => thread() });
	using sessions = new SessionsManagementService(fake.api);
	await sessions.initialize();
	using chat = createChatService(fake.api);
	const draft = sessions.createNewSession().composer!;
	using model = createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions);
	await model.initialize();
	using services = createInputServices(contextView, chat);
	using widget = services.createInstance(ChatWidget, dom.window.document.body, 'ide-task-mode', model, () => { },
		services.get(IContextMenuService), contextView, services.get(ICommandService), unavailableAccessibleViewService, notifications,
		undefined, undefined, undefined, undefined, undefined);
	widget.setVisible(true);
	model.selectAgent(undefined, 'plan');
	widget.appendToDraft(message);
	assert.equal((await widget.captureDraft())?.draft.text, message);
	await widget.acceptInput();
	assert.deepEqual(fake.turnStartRequests[0]?.input, [{ type: 'text', text: expected }]);
});

test('Welcome routes the accepted snapshot before model send and restores a rejected handoff', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using environment = toDisposable(() => dom.window.close());
	dom.window.HTMLElement.prototype.scrollTo = () => { };
	using contextView = new BrowserContextViewService(dom.window.document.body);
	const fake = fakeApi({ sessions: [], createSession: session('should-not-exist', 'thread') });
	using sessions = new SessionsManagementService(fake.api);
	await sessions.initialize();
	using chat = createChatService(fake.api);
	const draft = sessions.createNewSession().composer!;
	using model = createWidgetModel(chat, { kind: 'untitled', session: draft }, sessions);
	await model.initialize();
	using services = createInputServices(contextView, chat);
	let reject = false;
	const routed: { text: string; attachments: readonly string[]; }[] = [];
	const routing = new DeferredPromise<AbortSignal>();
	let handoff: DeferredPromise<boolean> | undefined;
	const submitHandler: NonNullable<IChatWidgetViewOptions['submitHandler']> = async (text, contexts, signal) => {
		assert.equal(await widget.captureDraft(), undefined, 'routing must use the accepted snapshot after the live input clears');
		if (handoff) {
			assert.ok(signal);
			await routing.complete(signal);
			return handoff.p;
		}
		routed.push({ text, attachments: await Promise.all(contexts.map(async context => (await context.resolve()).content)) });
		if (reject) { throw new Error('Cannot open chosen workspace'); }
		return true;
	};
	using widget = services.createInstance(ChatWidget, dom.window.document.body, 'welcome-routing', model, () => { },
		services.get(IContextMenuService), contextView, services.get(ICommandService), unavailableAccessibleViewService, notifications,
		undefined, undefined, undefined, undefined, { submitHandler });
	widget.setVisible(true);
	widget.appendToDraft('Route this accepted message');
	widget.addContext({ id: 'file', kind: 'file', name: 'notes.txt', resolve: async () => ({ name: 'notes.txt', content: 'Original captured content' }) });
	await widget.acceptInput();
	assert.equal(routed.length, 1);
	assert.ok(routed[0]!.text.includes('Route this accepted message'));
	assert.deepEqual(routed[0]!.attachments, ['Original captured content']);
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(sessions.sessions.length, 0);
	reject = true;
	widget.appendToDraft('Keep the failed handoff');
	await assert.rejects(widget.acceptInput(), /Cannot open chosen workspace/);
	assert.equal((await widget.captureDraft())?.draft.text, 'Keep the failed handoff');
	handoff = new DeferredPromise<boolean>();
	const cancelled = assert.rejects(widget.acceptInput(), isCancellationError);
	const signal = await routing.p;
	await model.interrupt();
	assert.equal(signal.aborted, true);
	await cancelled;
	await handoff.complete(false);
	await nextTask();
	assert.equal((await widget.captureDraft())?.draft.text, 'Keep the failed handoff');
	assert.equal(fake.turnStartRequests.length, 0);
	assert.equal(sessions.sessions.length, 0);
});

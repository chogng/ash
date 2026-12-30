import { createDraftSession, copySession, copyChat, createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { IDocsService } from '../../contrib/docs/common/docs.js';
import { ASH_CHAT_SOURCE } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { ChatViewFactory, IChatViewFactory } from '../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { ISessionFolderTrustRetryService, SessionFolderTrustRetryService } from '../../../workbench/services/sessions/browser/sessionFolderTrustRetryService.js';
import '../../contrib/chat/browser/sharedChatInputComposer.contribution.js';
import { SharedChatInputComposerContribution } from '../../../workbench/contrib/sessions/browser/chat/sharedChatInputComposerToolbar.js';
import { ISessionsChatViewStateService, SessionsChatViewStateService } from '../../../workbench/contrib/sessions/browser/chat/chatViewStateService.js';
import { createDisconnectedAgentHostInputCompletionService } from '../../../platform/agentHost/browser/appServerAgentService.js';

import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { emptyEditorGroupsService } from '../../../workbench/test/common/testWorkbenchContextKeys.js';

import { ISearchService } from '../../../workbench/services/search/common/search.js';
import { IVoiceInputModeService, VoiceInputModeService } from '../../../workbench/contrib/chat/browser/voiceInputMode/voiceInputMode.js';
import { registerTestWorkbenchHostServices } from '../../../workbench/test/common/workbenchHostTestServices.js';
import { ISCMService } from '../../../workbench/contrib/scm/common/scm.js';
import { SCMService } from '../../../workbench/contrib/scm/common/scmService.js';
import { BrowserImageEditorService } from '../../../workbench/services/imageEditor/browser/browserImageEditorService.js';
import { IImageEditorService } from '../../../workbench/services/imageEditor/common/imageEditorService.js';
import { IRemoteConnectionService, RemoteConnectionService, UnavailableRemoteConnectionApi } from '../../../platform/remote/common/remoteConnectionService.js';
import { ISessionChangesService } from '../../../workbench/services/sessions/common/sessionChangesService.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { createDisconnectedRendererApi } from '../../../workbench/browser/rendererApi.js';
import { IAgentHostInputCompletionService, IAgentThreadService, IAgentVoiceService, NullAgentVoiceService } from '../../../platform/agentHost/common/agentService.js';
import { ILanguageModelToolsService } from '../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';

import { CustomViewService } from '../../services/customView/browser/customViewService.js';
import { CustomViewNode } from '../../browser/parts/customViewNode.js';
import { SyncDescriptor } from '../../../platform/instantiation/common/descriptors.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH } from '../../../workbench/contrib/chat/common/widget/chatLayoutService.js';
import { AbstractCustomView, ICustomViewService } from '../../../workbench/contrib/sessions/browser/customView.js';
import { IPathService } from '../../../platform/path/common/pathService.js';
import { BrowserPathService } from '../../../workbench/services/path/browser/pathService.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../../platform/agentHost/common/appServerApi.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { EditorPanes } from '../../../workbench/browser/editor.js';
import { EditorPane, EditorPaneMatch } from '../../../workbench/browser/parts/editor/editorPane.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { URI } from '../../../base/common/uri.js';
import { emptyEditorServiceState } from '../../../workbench/test/common/testEditorService.js';
import { createTestFileService, registerTestComponentServices, createTestEditorServices } from '../../../workbench/test/common/testEditorServices.js';
import { registerTestTitlebarServices } from '../../../workbench/test/common/testTitlebarServices.js';
import { ITitleService } from '../../../workbench/services/title/browser/titleService.js';
import { IGitHubService as ISessionsGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import { IFileService, FileSystemProviderCapabilities } from '../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { IWorkspacesService } from '../../../platform/workspaces/common/workspaces.js';
import { TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { IDialogService, IFileDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IProjectService } from '../../../platform/projects/common/projectService.js';
import { DialogService } from '../../../workbench/services/dialogs/common/dialogService.js';
import { FileDialogService } from '../../../workbench/services/dialogs/browser/fileDialogService.js';
import { IHostService } from '../../../workbench/services/host/browser/host.js';
import { TestHostService } from '../../../workbench/services/host/test/browser/testHostService.js';
import type { IWebWorkspaceClient } from '../../../workbench/services/workspaces/browser/appServerWebWorkspaceClient.js';
import { registerTestVoiceInputServices } from '../../../workbench/test/common/testDictationServices.js';
import { registerTestExtensionService } from '../../../workbench/test/common/testExtensionServices.js';
import { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } from '../../../platform/dictation/common/dictation.js';
import { ISpeechService } from '../../../workbench/contrib/speech/common/speechService.js';
import { SpeechService } from '../../../workbench/contrib/speech/browser/speechService.js';
import { observableValue } from '../../../base/common/observable.js';
import { isCancellationError } from '../../../base/common/errors.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable, Disposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { type ICommandEvent, ICommandService } from '../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { IChatService, type ThreadUpdateEnvelope } from '../../../workbench/services/chat/common/chatService.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession, ISessionComposerState } from '../../../workbench/services/sessions/common/session.js';
import { type IAuxiliaryWindow, IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { LocalChatSessionUri } from '../../../workbench/contrib/chat/common/model/chatUri.js';
import { fillChatReferenceDragData } from '../../../workbench/contrib/sessions/browser/dnd.js';
import { readSessionChatResource } from '../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { IChatWindowService } from '../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { registerTestChatWindowParts } from '../../../workbench/contrib/chatWindow/test/browser/chatWindowTestServices.js';
import { getSingletonServiceDescriptors } from '../../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { SessionGridPane, SessionGridPaneKind } from '../../../workbench/services/sessions/browser/sessionGridPane.js';
import { ISessionHostService } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { SessionHostService } from '../../../workbench/contrib/sessions/browser/sessionHostService.js';
import { ISessionsPartService } from '../../../workbench/services/sessions/browser/sessionsPartService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';
import { ISessionsConversationService } from '../../../workbench/services/sessions/common/sessionsConversation.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { ISessionsService, SessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IArtifactCatalogService } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService, createTestDocsService } from '../common/testArtifactCatalogService.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { ChatTipService, IChatTipService } from '../../../workbench/contrib/chat/browser/chatTipService.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { BrowserLifecycleService } from '../../../workbench/services/lifecycle/browser/lifecycleService.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IWindowContributions } from '../../browser/windowContributions.js';
import { IChatWidgetService } from '../../../workbench/contrib/chat/browser/chat.js';
import { ChatConfiguration } from '../../../workbench/contrib/chat/common/constants.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { unavailableOperation } from '../../../platform/agentHost/browser/disconnectedAppServer.js';
import { createDisconnectedLocalGitService } from '../../../platform/git/browser/appServerLocalGitService.js';
import { ISessionFolderAuthorizationService } from '../../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';
import { IBrowserViewWorkbenchService } from '../../../workbench/contrib/browserView/common/browserView.js';
import { ILocalGitService } from '../../../platform/git/common/localGitService.js';
import { BrowserLayoutService, ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { getWindowById, getWindowId } from '../../../base/browser/window.js';

ensureNoDisposablesAreLeakedInTestSuite();

const browserEnvironment = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	MouseEvent: browserEnvironment.window.MouseEvent,
	FileReader: browserEnvironment.window.FileReader,
	navigator: browserEnvironment.window.navigator,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}
Object.defineProperty(browserEnvironment.window, 'ResizeObserver', { configurable: true, value: globalThis.ResizeObserver });
await import('../../browser/parts/sessionsPartContent.registration.js');
const { registerSessionsParts } = await import('../../browser/parts/sessionsParts.js');
const { SessionsGridContent } = await import('../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js');
const { registerTitleService } = await import('../../browser/titleService.js');
await import('../../contrib/canvasEditor/browser/canvasEditor.contribution.js');
await import('../../../workbench/contrib/chat/browser/chat.shared.contribution.js');
const { registerSessionsChatWindows } = await import('../../contrib/chatWindow/browser/chatWindow.contribution.js');
const { SessionFileSearchService } = await import('../../contrib/editor/browser/emptyFileEditorSearch.js');
await import('../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js');
const { NewChatWidget } = await import('../../../workbench/contrib/sessions/browser/chat/newChatWidget.js');
const { NativeChatPaneFactory } = await import('../../contrib/chat/browser/nativeChatPaneFactory.js');
const { NativeChatWidget } = await import('../../contrib/chat/browser/widget/nativeChatWidget.js');
const { INativeChatModelPreferencesService, NativeChatModelPreferencesService } = await import('../../contrib/chat/browser/nativeChatModelPreferencesService.js');
const { createCodeEditorServices } = await import('../../../editor/test/browser/testCodeEditor.js');

const mainWindow = getWindowById(getWindowId(browserEnvironment.window as unknown as Window)!)!;
suiteTeardown(() => {
	mainWindow.disposables.dispose();
	browserEnvironment.window.close();
	for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'FileReader', 'navigator']) Reflect.deleteProperty(globalThis, name);
});

test('custom views use the initial chat content width unless explicitly sized or filled', async () => {
	using services = createTestEditorServices();
	using events = new Emitter<void>();
	const contextMenus: IContextMenuService = {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom', onDidShowContextMenu: events.event, onDidHideContextMenu: events.event,
		showContextMenu() { }, hideContextMenu() { },
	};
	await services.get(IConfigurationService).updateValue(ChatConfiguration.MaxContentWidth, 420);
	for (const [width, layout, expected] of [[undefined, undefined, `${CHAT_DEFAULT_MAX_CONTENT_WIDTH}px`], [640, undefined, '640px'], [640, 'fill', 'none']] as const) {
		class Page extends AbstractCustomView {
			readonly title = observableValue(this, 'Page');
			override readonly maxWidth = width;
			render(): void { }
			layout(): void { }
		}
		const host = document.createElement('div');
		using view = new CustomViewNode(host, { id: 'page', ctor: new SyncDescriptor(Page), layout }, services, contextMenus);
		for (const selector of ['.ash-custom-view-header', '.ash-custom-view-body']) {
			assert.equal(host.querySelector<HTMLElement>(selector)!.style.maxWidth, expected);
		}
	}
});

test('SessionsParts connects and disposes retained Chat and Code content through the window services', async () => {
	const dom = browserEnvironment;
	using windowLifetime = toDisposable(() => {
		// jsdom.close() does not dispatch the browser lifecycle that retires window monitors.
		dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide'));
	});
	using resources = new DisposableStore();
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	dom.window.HTMLElement.prototype.scrollTo = () => undefined;
	dom.window.document.body.replaceChildren();
	const onDidChange = resources.add(new Emitter<void>());
	let catalog: readonly ISession[] = [];
	let untitledSessions: readonly ISessionComposerState[] = [];
	let nextUntitledSessionId = 0;
	let activeUntitledSessionId: string | undefined;
	const sessionService: ISessionsManagementService = {
		_serviceBrand: undefined,
		getSessions: () => [],
		getSession: id => catalog.find(session => session.sessionId === id),
		pendingArchives: observableValue<ReadonlySet<string>>('pending archives', new Set()),
		navigationRevision: 0,
		onDidChange: onDidChange.event,
		onDidChangeSessions: Event.None,
		getDraftSession: () => undefined,
		getSessionForChatResource: () => undefined,

		createNewChatInSession(): never { throw new Error('Unexpected chat'); },
		sendRequest(): never { throw new Error('Unexpected request'); },
		onDidReplaceSession: Event.None,
		onDidDeleteSession: Event.None,
		getSessionReplacement: () => undefined, getReplacedDraft: () => undefined,
		get sessions() { return catalog; },
		active: undefined,
		get untitledSessions() { return untitledSessions; },
		get activeUntitledSession() { return untitledSessions.find(session => session.untitledSessionId === activeUntitledSessionId); },
		state: 'ready',
		primaryCatalogReady: true,
		error: undefined,
		whenDirectoriesReady(): Promise<void> { return Promise.resolve(); },
		async initialize() { },
		async refresh() { },
		async readCatalog(sessionId) { return catalog.find(session => session.sessionId === sessionId); },
		async listAgents() { return []; },
		registerThreadRequestHandler(): never { throw new Error('Unexpected project Bot registration'); },
		async prepareThread() { },
		async openThread() { },
		selectThread() { },
		async interruptThread() { },
		createNewSession() {
			const untitledSession = { untitledSessionId: `untitled-${++nextUntitledSessionId}`, title: 'New code session', model: undefined, agent: undefined, workspace: { type: 'current' as const } };
			untitledSessions = [...untitledSessions, untitledSession];
			activeUntitledSessionId = untitledSession.untitledSessionId;
			onDidChange.fire();
			return createDraftSession(untitledSession);
		},
		async resolveNewSessionTarget() { return { providerId: 'test', workspace: { type: 'current' as const } }; },
		restoreUntitledSession(session) {
			untitledSessions = [session, ...untitledSessions];
			onDidChange.fire();
		},
		selectUntitledSession(untitledSessionId) {
			activeUntitledSessionId = untitledSessionId;
			onDidChange.fire();
		},
		discardUntitledSession(untitledSessionId) {
			untitledSessions = untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
			if (activeUntitledSessionId === untitledSessionId) activeUntitledSessionId = untitledSessions[0]?.untitledSessionId;
			onDidChange.fire();
		},
		canEditUntitledSessionContext(): boolean { return false; },
		setUntitledSessionCreationKind(): never { throw new Error('Unexpected artifact draft edit'); },
		setUntitledSessionCreationDocument(): never { throw new Error('Unexpected artifact draft edit'); },
		setUntitledSessionModel() { },
		setUntitledSessionDefaultModel() { },
		setUntitledSessionReasoningEffort() { },
		setUntitledSessionAgent() { },
		setUntitledSessionProject(): never { throw new Error('Unexpected draft project edit'); },
		setUntitledSessionWorkspace() { throw new Error('Unexpected workspace edit'); },
		async resolveUntitledSessionWorkspace() { return undefined; },
		invalidatePreparedThread() { throw new Error('Unexpected missing thread'); },
		cancelUntitledSessionPreparation() { throw new Error('Unexpected preparation cancellation'); },
		async materializeUntitledSession() {
			throw new Error('Session creation is unavailable');
		},
		promoteUntitledSession() { },
		completeBackgroundSend(): never { throw new Error('Unexpected background send'); },
		async ensureActiveThread() {
			throw new Error('No active thread');
		},
		async startNewSession() {
			throw new Error('Session creation is unavailable');
		},
		async stopSession() {
			throw new Error('Session stopping is unavailable');
		},
		async setModel() {
			throw new Error('Model selection is unavailable');
		},
		async archiveSession() {
			throw new Error('Session archiving is unavailable');
		},
		async archiveChat() { throw new Error('Chat archiving is unavailable'); },
		async renameSession() { throw new Error('Unexpected rename'); },
		async deleteSession() { throw new Error('Unexpected deletion'); },
		async unarchiveSession() {
			throw new Error('Session restoration is unavailable');
		},
	};
	const threadUpdates = resources.add(new Emitter<ThreadUpdateEnvelope>());
	const transcriptUpdates = resources.add(new Emitter<import('../../../workbench/services/chat/common/chatService.js').ThreadTranscriptUpdateEnvelope>());
	const ready = resources.add(new Emitter<void>());
	const chatService: IChatService & ILanguageModelsService = {
		_serviceBrand: undefined,
		rewriteRequest: async () => { throw new Error('Unexpected request rewrite'); },
		renameThread: async () => { throw new Error('Unexpected rename'); },
		configureAdvisor: async () => { },
		consultAdvisor: async () => { },
		readContextUsage: async () => { throw new Error('No active Thread'); },
		readAdvisorDefault: async () => null,
		saveAdvisorDefault: async () => { },
		onDidSubmitRequest: () => toDisposable(() => { }),
		onDidChangeSession: Event.None,
		getInteractionOffer: () => undefined, onDidChangeInteractionOffer: Event.None, onDidUpdateThread: threadUpdates.event,
		onDidUpdateThreadTranscript: transcriptUpdates.event,
		onDidUpdateGoal: () => toDisposable(() => { }),
		onDidBecomeReady: ready.event,
		onDidChangeModels: ready.event,
		onDidChangeQueue: ready.event,
		onDidUpdateTurnChanges: () => toDisposable(() => { }),
		discoverProviderModels: async () => [],
		async listModels() { return []; },
		getDefaultNewChatModel() { return undefined; },
		async rememberSelectedModel() { },
		readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
		readModelDefaults: async () => ({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }),
		saveReasoningEffort: async () => { },
		async listModelCatalog() { return []; },
		async listModelProviders() { return []; },
		async readProviderSubscriptionQuota() { return { plan: null, membershipStatus: null, monthly: null, renewal: null, limits: [] }; },
		async setProviderSubscriptionReuse() { },
		setModelPreferences: async () => { },
		readApprovalReviewModel: async () => ({ type: 'automatic' }),
		setApprovalReviewModel: async () => { },
		listCustomModelProviders: async () => [],
		removeCustomModelProvider: async () => { },
		saveCustomModelProvider: async () => { },
		testProviderConnection: async () => ({ type: 'passed', modelIds: [] }),
		runModelDiagnostics: async () => undefined,
		testProviderModel: async () => ({ type: 'passed' }),
		async setModelProviderApiKey() { },
		async removeModelProviderApiKey() { },
		async listAdvisorModels() { return []; },
		async refreshModels() { return []; },
		isModelVisible() { return true; },
		async setModelVisible() { },
		async listSlashCommands() { return []; },
		async readCheckpoints() { return []; },
		async readHistoryState() { return { sequence: 0, canUndo: false, canRedo: false }; },
		async moveHistory() { throw new Error('History is not configured in this fixture'); },
		async restoreCheckpoint() { throw new Error('Checkpoint restore is not configured in this fixture'); },
		async readThread() { throw new Error('No active Thread'); },
		async subscribeThread() { throw new Error('No active Thread'); },
		async unsubscribeThread() { },
		askInline: async () => { throw new Error('Unexpected inline question in this fixture'); },
		async startReview() { throw new Error('Unexpected review in this fixture'); },
		async startTurn() { },
		async queueTurn() { },
		async readQueue() { return []; },
		getPendingRequests: async () => { throw new Error('Unexpected queue operation'); },
		movePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		pausePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		resumePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		editPendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		removePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		steerPendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		sendPendingRequestImmediately: async () => { throw new Error('Unexpected queue operation'); },
		async compactContext() { },
		async steerTurn() { },
		async interruptTurn() { },
		async resolveInteraction() { },
		async listTurnChanges() { return []; },
		async readThreadChanges() { throw new Error('No Thread changes'); },
		async readThreadChangeFile() { throw new Error('No Thread change file'); },
		async readTurnChange() { throw new Error('No ChangeSet'); },
		async readTurnChangeFile() { throw new Error('No ChangeSet file'); },
		async generateTurnChangeMessage() { return []; },
		async updateTurnChangeDraft() { return []; },
		async prepareTurnCommit() { throw new Error('No selected changes'); },
		async readTurnCommit() { throw new Error('No selected changes'); },
		async readTurnCommitFile() { throw new Error('No selected changes'); },
		async commitTurnChange() { return []; },
		async discardThreadChanges() { return []; },
	};
	const contextMenuEvents = resources.add(new Emitter<void>());
	const contextMenuService: IContextMenuService = {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		onDidShowContextMenu: contextMenuEvents.event,
		onDidHideContextMenu: contextMenuEvents.event,
		showContextMenu() { },
		hideContextMenu() { },
	};
	const contextViewService: IContextViewService = {
		_serviceBrand: undefined,
		container: dom.window.document.body,
		show() { return false; },
		hide() { },
		layout() { },
	};
	const commandEvents = resources.add(new Emitter<ICommandEvent>());
	let workspaceChangesReads = 0;
	const commandService: ICommandService = {
		_serviceBrand: undefined,
		onWillExecuteCommand: commandEvents.event,
		onDidExecuteCommand: commandEvents.event,
		async executeCommand<T>(id: string) {
			if (id === 'git.getChangesSummary') {
				workspaceChangesReads++;
				return { files: 66, additions: 1803, deletions: 313 } as T;
			}
			throw new Error('No commands registered');
		},
	};
	const editorRoot = createCodeEditorServices(resources);
	registerTestWorkbenchHostServices(editorRoot, createDisconnectedRendererApi());
	editorRoot.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	registerTestExtensionService(resources, editorRoot);
	const services = resources.add(editorRoot.createChild());

	services.registerInstance(IHostService, new TestHostService());
	registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
	services.registerInstance(IAgentVoiceService, createDisconnectedRendererApi().agentVoice ?? NullAgentVoiceService);
	services.registerInstance(IAgentThreadService, createDisconnectedRendererApi().thread);
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());
	services.registerSingleton(IPathService, () => services.createInstance(BrowserPathService));
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerInstance(ISessionsGitHubService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		getSessionPullRequests: () => [], watchSessionPullRequests: () => toDisposable(() => { }), getSessionIssues: () => [], attachIssue: async () => { }, detachIssue: async () => { },
		initialize() { },
		attachPullRequest: async () => { throw new Error('Unexpected PR attachment'); },
		detachPullRequest: async () => { throw new Error('Unexpected PR removal'); },
		invokePullRequestArtifact: async () => { throw new Error('Unexpected PR artifact action'); },
	});
	services.registerInstance(ILanguageModelsService, chatService);
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IChatService, chatService);
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { assert.fail('Unexpected editor navigation'); }, focusActiveEditor: () => { } });
	services.registerInstance(IAppServerSkillApi, { _serviceBrand: undefined, onDidChangeSkills: ready.event, readTextResource: async () => { throw new Error('No Skill body in this test fixture'); }, list: async () => ({ generation: 0, skills: [] }), read: async () => ({ revision: 0, catalog: { generation: 0, skills: [] }, diagnostics: [] }), registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: async () => { } });
	services.registerInstance(IChatSessionNavigationService, { openConversation: async () => { throw new Error('Unexpected conversation navigation'); } } as unknown as IChatSessionNavigationService);
	services.registerSingleton(ISpeechService, () => services.createInstance(SpeechService));
	services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
	services.registerSingleton(IVoiceInputModeService, () => services.createInstance(VoiceInputModeService));
	using notifications = new TestNotificationService();
	services.registerInstance(IContextMenuService, contextMenuService);
	services.registerInstance(IContextViewService, contextViewService);
	const dialogs = resources.add(new DialogService());
	services.registerInstance(IDialogService, dialogs);
	const unexpectedFileOperation = async (): Promise<never> => { throw new Error('Unexpected file operation'); };
	services.registerSingleton(IFileService, () => createTestFileService({
		capabilities: FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy,
		onDidChangeCapabilities: Event.None,
		watch: (): IDisposable => Disposable.None,
		onDidChangeFiles: Event.None, stat: unexpectedFileOperation, readDirectory: unexpectedFileOperation, readFile: unexpectedFileOperation, writeFile: unexpectedFileOperation, createFile: unexpectedFileOperation, createDirectory: unexpectedFileOperation, copy: unexpectedFileOperation, rename: unexpectedFileOperation, delete: unexpectedFileOperation
	}));
	services.registerInstance(IUriIdentityService, resources.add(services.createInstance(UriIdentityService)));
	services.registerInstance(IWorkspaceContextService, resources.add(new TestWorkspaceService({ id: 'sessions-test', folders: [] })));
	services.registerInstance(IProjectService, { onDidChange: Event.None, list: async () => [] } as unknown as IProjectService);
	services.registerInstance(IWorkspacesService, {
		onDidChangeRecentlyOpened: Event.None,
		getRecentlyOpened: async () => ({ workspaces: [] }),
	} as unknown as IWorkspacesService);

	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(INotificationService, notifications);
	const storage = resources.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'test', flushInterval: 0 }));
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!services.has(IDocsService)) services.registerInstance(IDocsService, createTestDocsService());
	services.registerInstance(ILayoutService, resources.add(new BrowserLayoutService({ root: dom.window.document.body })));
	registerTestVoiceInputServices(services);
	services.registerInstance(ISessionsManagementService, sessionService);
	services.registerInstance(ISessionsProvidersService, resources.add(new SessionsProvidersService()));
	services.registerInstance(ISessionsRecentWorkspacesService, services.createInstance(SessionsRecentWorkspacesService));
	const initialDrafts = ['saved-first', 'saved-second'].map(untitledSessionId => ({ untitledSessionId, title: 'New code session', workspace: { type: 'current' } }));
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: initialDrafts, visible: initialDrafts.map(session => ({ kind: 'untitled', session })), active: 1,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const customViews = resources.add(services.createInstance(CustomViewService, undefined));
	services.registerInstance(ICustomViewService, customViews);
	services.registerInstance(ICommandService, commandService);
	using viewService = services.createInstance(SessionsService, undefined);
	services.registerInstance(ISessionsService, viewService);
	const hosts = new SessionHostService();
	services.registerInstance(ISessionHostService, hosts);
	resources.add(hosts.registerHost(viewService.gridHost));
	assert.equal(hosts.getHostOfWindow(mainWindow.id), viewService.gridHost);
	services.registerSingleton(ISessionGitActionsService, () => services.createInstance(SessionGitActionsService));
	await viewService.initialize();
	services.registerInstance(IChatTipService, resources.add(services.createInstance(ChatTipService)));
	services.registerSingleton(INativeChatModelPreferencesService, () => services.createInstance(NativeChatModelPreferencesService));
	Object.defineProperty(dom.window.performance, 'getEntriesByType', { value: () => [] });
	services.registerInstance(ILifecycleService, resources.add(services.createInstance(BrowserLifecycleService, { ownerWindow: dom.window as unknown as Window, onError: (error: unknown) => { throw error; } })));
	const openedPopups: { id: number; document: Document; window: JSDOM['window']; close(): void; focused: boolean; focusCount: number; }[] = [];
	let pendingPopup: DeferredPromise<void> | undefined;
	const popupLayoutError = new Error('Popup layout failed after mounting');
	let failPopupLayout = false;
	services.registerInstance(IAuxiliaryWindowService, resources.add(new class extends Disposable {
		declare readonly _serviceBrand: undefined;
		readonly onDidOpenWindow = Event.None;
		private readonly windows = new Map<number, IAuxiliaryWindow>();
		async open() {
			const popup = new JSDOM('', { pretendToBeVisual: true });
			popup.window.HTMLElement.prototype.scrollTo = () => undefined;
			resources.add(toDisposable(() => popup.window.close()));
			const closed = resources.add(new Emitter<void>());
			const id = 101 + openedPopups.length;
			const state = { id, document: popup.window.document, window: popup.window, close: () => closed.fire(), focused: false, focusCount: 0 };
			openedPopups.push(state);
			popup.window.document.hasFocus = () => state.focused;
			popup.window.focus = () => { state.focusCount++; };
			const layoutError = failPopupLayout ? popupLayoutError : undefined;
			await pendingPopup?.p;
			const auxiliary = resources.add(new class extends Disposable {
				readonly id = id;
				readonly window = popup.window as unknown as Window;
				readonly container = state.document.body;
				readonly onWillLayout = Event.None;
				readonly onDidLayout = Event.None;
				readonly onBeforeUnload = Event.None;
				readonly onDidClose = closed.event;
				readonly whenStylesHaveLoaded = Promise.resolve();
				async focus(): Promise<void> { this.window.focus(); }
				layout(): void { if (layoutError) throw layoutError; }
				createState(): never { throw new Error('Unexpected popup state capture'); }
				protected override disposeCore(): void {
					this.container.replaceChildren();
					super.disposeCore();
				}
			}());
			this.windows.set(id, auxiliary);
			resources.add(closed.event(() => this.windows.delete(id)));
			return auxiliary;
		}
		getWindow(id: number) { return this.windows.get(id); }
	}()));
	using editorServices = createTestEditorServices(undefined, services, dom.window.document);
	services.registerInstance(IFileDialogService, editorServices.createInstance(FileDialogService, { kind: 'server', client: {} as IWebWorkspaceClient, quickInput: () => { throw new Error('Unexpected picker'); }, fileService: () => { throw new Error('Unexpected files'); }, workspaceRoot: () => undefined }, () => dialogs));
	const paneServices = registerTestTitlebarServices(registerTestComponentServices(editorServices));
	dom.window.document.title = 'Ash Sessions';
	registerTitleService(dom.window.document.body, 'Ash', paneServices);
	const titleService = paneServices.get(ITitleService);
	registerTestChatWindowParts(resources, paneServices, dom.window.document.body, paneServices.get(IAuxiliaryWindowService));
	const titlebar = dom.window.document.querySelector('.ash-sessions-titlebar');
	assert.ok(titlebar);
	assert.equal(dom.window.document.querySelectorAll('.ash-sessions-titlebar').length, 1);
	assert.equal(dom.window.document.title, 'Ash Sessions');
	paneServices.registerInstance<IBrowserViewWorkbenchService | undefined>(IBrowserViewWorkbenchService, undefined);
	paneServices.registerInstance(IRemoteConnectionService, resources.add(new RemoteConnectionService(UnavailableRemoteConnectionApi)));
	const openedChanges: { resource: string; groupId: number | undefined; }[] = [];
	paneServices.registerInstance(ISessionChangesService, {
		_serviceBrand: undefined,
		openChangesEditor: async (resource: URI, _options: unknown, group?: { groupId: number; }) => {
			openedChanges.push({ resource: resource.toString(), groupId: group?.groupId });
			return undefined;
		},
	} as ISessionChangesService);
	paneServices.registerInstance(ILocalGitService, createDisconnectedLocalGitService(unavailableOperation));
	paneServices.registerInstance(ISessionFolderTrustRetryService, new SessionFolderTrustRetryService());
	paneServices.registerInstance(ISessionFolderAuthorizationService, { _serviceBrand: undefined, isTrusted: async () => true, authorize: async () => true });
	paneServices.registerInstance(ILayoutService, Object.assign(services.get(ILayoutService), {
		onDidChangePartVisibility: Event.None, isPartVisible: () => true,
	}));
	paneServices.registerInstance(IEditorGroupsService, emptyEditorGroupsService);
	paneServices.registerInstance(IAgentHostInputCompletionService, createDisconnectedAgentHostInputCompletionService());
	paneServices.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());


	paneServices.registerInstance(ISearchService, {
		_serviceBrand: undefined,
		registerSearchResultProvider: () => { throw new Error('Search registration is outside this composer fixture'); },
		fileSearch: async () => ({ results: [], messages: [] }),
		textSearch: async () => { throw new Error('Text search is outside this composer fixture'); },
	});
	paneServices.registerSingleton(ISCMService, () => paneServices.createInstance(SCMService));
	paneServices.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, activeEditor: undefined, visibleEditors: [],
		openEditor: async () => { throw new Error('Unexpected editor navigation'); }, focusActiveEditor: () => { },
	});
	const providerScopes: typeof paneServices[] = [];
	paneServices.registerInstance(ISessionProviderScopeService, {
		_serviceBrand: undefined,
		onDidChange: Event.None, onDidChangeScopes: Event.None,
		getScopes: () => [], getScope: () => { throw new Error('Unexpected host routing'); }, getProviderScope: () => { throw new Error('Unexpected host routing'); },
		createScope: () => {
			const scope = paneServices.createChild();
			providerScopes.push(scope);
			return scope;
		},
	});
	paneServices.registerInstance(IImageEditorService, resources.add(paneServices.createInstance(BrowserImageEditorService)));
	paneServices.registerInstance(ISessionsChatViewStateService, new SessionsChatViewStateService());
	using composerContribution = paneServices.createInstance(SharedChatInputComposerContribution);
	paneServices.registerSingleton(IChatViewFactory, () => paneServices.createInstance(ChatViewFactory));
	const chatWindowRegistration = getSingletonServiceDescriptors().find(([id]) => id === IChatWindowService);
	assert.ok(chatWindowRegistration);
	paneServices.registerCollection(new ServiceCollection(chatWindowRegistration));
	const partsRegistration = getSingletonServiceDescriptors().find(([id]) => id === ISessionsPartService);
	assert.ok(partsRegistration);
	assert.equal(partsRegistration[1].supportsDelayedInstantiation, false);
	paneServices.registerCollection(new ServiceCollection(partsRegistration));
	assert.throws(() => paneServices.get(ISessionsPartService), /sessions.windowContributions/);
	const comparisonControls = dom.window.document.createElement('section');
	paneServices.registerInstance(IWindowContributions, {
		_serviceBrand: undefined,
		createPanes(scope, lifetime, createNewSession) {
			const nativeChat = lifetime.add(scope.createInstance(NativeChatPaneFactory));
			return {
				createChatPane: (container, panelId, selection) => nativeChat.createPane(container, panelId, selection, createNewSession),
				createComparisonControls: container => {
					container.prepend(comparisonControls);
					return toDisposable(() => comparisonControls.remove());
				},
			};
		},
	} as IWindowContributions);
	using partsLifetime = new DisposableStore();
	const parts = registerSessionsParts(paneServices, partsLifetime);
	const { mainPart: part, mainContent: content } = parts;
	const grid = paneServices.get(ISessionsPartService);
	assert.equal(grid, parts);
	assert.equal(part.getContent(SessionsGridContent), content);
	assert.equal(paneServices.get(ISessionsConversationService), content);
	using chatWindowRegistrationLifetime = registerSessionsChatWindows(paneServices, part.domNode.ownerDocument);
	using commands = new CommandService(paneServices);
	const [left, right] = viewService.codePanes.get();
	assert.ok(grid.getViewOfPane(left));
	const originalView = grid.getViewOfPane(right);
	assert.ok(originalView);
	assert.equal(grid.getActiveSessionView(), originalView);
	assert.throws(() => viewService.setChatSource('missing-source'), /Unknown Chat view source/);
	assert.equal(viewService.activePane.get(), right);
	assert.equal(grid.getActiveSessionView(), originalView);
	const sources = paneServices.get(IChatViewFactory);
	const sourceView = (element: HTMLElement) => ({
		element: element.ownerDocument.createElement('section'),
		setSplit() { }, setVisible() { }, dispose() { }, [Symbol.dispose]() { }, focus() { },
		addContext() { }, appendToDraft() { }, async startVoiceConversation() { },
	});
	using nativeSource = sources.registerSource(ASH_CHAT_SOURCE, sourceView);
	using contributedSource = sources.registerSource('test-source', sourceView);
	viewService.setChatSource(ASH_CHAT_SOURCE);
	assert.equal(viewService.activePane.get(), viewService.compactPane);
	assert.ok(comparisonControls.parentElement?.classList.contains('desktop-chat-source'));
	assert.equal(grid.getViewOfPane(right), undefined);
	const compactView = grid.getViewOfPane(viewService.compactPane);
	assert.ok(compactView);
	assert.equal(grid.getActiveSessionView(), compactView);
	viewService.setChatSource('test-source');
	assert.notEqual(grid.getActiveSessionView(), compactView);
	assert.equal(grid.getViewOfPane(viewService.compactPane), undefined);
	contributedSource.dispose();
	assert.equal(comparisonControls.parentElement?.classList.contains('desktop-chat-source'), false);
	assert.equal(viewService.activePane.get(), right);
	assert.equal(grid.getActiveSessionView(), originalView);
	viewService.setChatSource(ASH_CHAT_SOURCE);
	assert.equal(grid.getActiveSessionView(), compactView);
	viewService.setChatSource(undefined);
	assert.equal(grid.getActiveSessionView(), originalView);

	await content.captureActiveDraft();
	assert.equal(part.domNode.dataset.part, 'sessions');
	assert.equal(part.domNode.querySelector('.ash-sessions-surface-header'), null);
	assert.ok(part.domNode.querySelector('.ash-sessions-chat-view'));
	assert.equal(part.domNode.querySelectorAll('.ash-sessions-chat-slot').length, 2);
	assert.equal(part.domNode.querySelectorAll('.ash-chat-input-part').length, 2);
	assert.equal(part.domNode.querySelectorAll('.ash-sessions-chat-input .ash-chat-input-editor').length, 2);
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(part.domNode.querySelectorAll('.ash-chat-input-tip').length, 0);
	const widths = () => [...part.domNode.querySelectorAll<HTMLElement>('.ash-chat-content-layout')].map(node => node.style.getPropertyValue('--ash-chat-content-max-width'));
	const sessionWidths = () => [...part.domNode.querySelectorAll<HTMLElement>('.ash-sessions-chat-slot')].map(node => node.style.getPropertyValue('--ash-session-centered-content-max-width'));
	assert.deepEqual(widths(), ['100%', '100%']);
	assert.deepEqual(sessionWidths(), ['768px', '768px']);
	await paneServices.get(IConfigurationService).updateValue(ChatConfiguration.MaxContentWidth, 840);
	assert.deepEqual(sessionWidths(), ['840px', '840px']);
	assert.deepEqual(widths(), ['100%', '100%']);
	const initialWidgets = paneServices.get(IChatWidgetService).getAllWidgets().filter(widget => widget instanceof NewChatWidget);
	assert.equal(initialWidgets.length, 2);

	(part.domNode.querySelector('.ash-sessions-chat-slot input, .ash-sessions-chat-slot textarea') as HTMLElement).focus();
	assert.ok(part.domNode.querySelector('.ash-sessions-chat-slot.active'));
	assert.equal(grid.getFocusedSessionView(), grid.getViewOfPane(left));
	assert.equal(grid.getActiveSessionView(), grid.getViewOfPane(left));
	assert.equal(part.domNode.querySelector('.ash-editor-group, .ash-editor-title-control, [role=tab]'), null);
	const closeButtons = part.domNode.querySelectorAll<HTMLButtonElement>('.ash-sessions-chat-slot-close:not([hidden]) button');
	assert.equal(closeButtons.length, 2);
	const closingChat = closeButtons[1]!.closest('.ash-sessions-chat-slot')?.querySelector('.ash-sessions-chat-content');
	assert.ok(closingChat?.isConnected);
	closeButtons[1]!.click();
	assert.equal(part.domNode.querySelector('.ash-sessions-chat-slot-close:not([hidden])'), null);
	await content.captureActiveDraft();
	assert.equal(closingChat.isConnected, false);
	assert.deepEqual(widths(), ['840px']);
	await paneServices.get(IConfigurationService).updateValue(ChatConfiguration.MaxContentWidth, undefined);
	assert.deepEqual(widths(), ['768px']);
	assert.deepEqual(sessionWidths(), ['768px']);
	assert.equal(part.domNode.querySelectorAll('.ash-sessions-chat-slot').length, 1);
	assert.ok(part.domNode.querySelector('.ash-sessions-chat-view.single-chat'));
	const retainedInput = part.domNode.querySelector('.ash-chat-input-part');
	const draft = { text: '/plan Keep this Chat draft chat.txt Tool selection: 1 disabled ', contexts: [{ id: 'chat-file', kind: 'file', name: 'chat.txt', content: 'Chat context', reference: { start: 27, end: 35 } }, { id: 'tool-selection', kind: 'toolSelection', name: 'Tool selection: 1 disabled', content: '["read_file"]', reference: { start: 36, end: 62 } }] };
	content.restoreDraft(draft);
	const selected = viewService.codeHost.selection.get()!;
	assert.equal(selected.kind, 'untitled');
	part.setVisible(false);
	assert.equal(part.domNode.hidden, true);
	content.adjustChatContentWidth(dom.window.document.body);
	const guides = dom.window.document.body.querySelector<HTMLElement>(':scope > .ash-chat-content-width-preview')!;
	assert.equal(guides.style.getPropertyValue('--ash-chat-content-max-width'), '768px');
	const slider = guides.querySelector('input')!;
	slider.valueAsNumber = 0;
	slider.dispatchEvent(new dom.window.Event('input'));
	assert.equal(guides.style.getPropertyValue('--ash-chat-content-max-width'), '600px');
	slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
	assert.equal(guides.isConnected, false);
	assert.deepEqual(widths(), ['768px']);
	part.setVisible(true);
	part.focus();
	assert.equal(part.domNode.hidden, false);
	assert.ok(retainedInput?.contains(dom.window.document.activeElement));
	assert.equal(part.domNode.querySelector('.ash-chat-input-part'), retainedInput);
	assert.equal(paneServices.get(IChatWidgetService).getAllWidgets().filter(widget => widget instanceof NewChatWidget).length, 1);
	assert.equal(initialWidgets.filter(widget => widget.isDisposed).length, 1);
	const firstTip = part.domNode.querySelector('.ash-chat-input-tip');
	assert.ok(firstTip);
	assert.match(firstTip.textContent ?? '', /Attach text files or images with Add context at the lower left/u);
	viewService.activateSelection(viewService.codeHost.selection.get()!);
	assert.equal(part.domNode.querySelector('.ash-chat-input-tip'), firstTip);
	const configuration = paneServices.get(IConfigurationService);
	firstTip.querySelector<HTMLButtonElement>('button[aria-label="Dismiss tip"]')!.focus();
	await configuration.updateValue(ChatConfiguration.TipsEnabled, false);
	assert.equal(part.domNode.querySelector('.ash-chat-input-tip'), null);
	assert.ok(retainedInput?.querySelector('.ash-chat-input-container')?.contains(dom.window.document.activeElement));
	await configuration.updateValue(ChatConfiguration.TipsEnabled, true);
	const restoredTip = part.domNode.querySelector('.ash-chat-input-tip');
	assert.ok(restoredTip);
	restoredTip.querySelector<HTMLButtonElement>('button[aria-label="Dismiss tip"]')!.click();
	assert.equal(part.domNode.querySelector('.ash-chat-input-tip'), null);
	assert.equal(services.get(IChatTipService).getWelcomeTip()?.id, 'plan');
	assert.deepEqual((await content.captureActiveDraft())?.draft, draft);
	const second = viewService.openNewSession('Another draft');
	const separateDraft = { text: '/plan Keep this second draft code.ts ', contexts: [{ id: 'code-file', kind: 'file', name: 'code.ts', content: 'Code context', reference: { start: 29, end: 36 } }] };
	content.restoreDraft(separateDraft);
	await content.captureActiveDraft();
	assert.equal(part.domNode.querySelectorAll('.ash-chat-input-part').length, 1);
	assert.deepEqual((await content.captureActiveDraft())?.draft, separateDraft);
	assert.deepEqual(readNewChatDraftState(storage, `untitled:${second.untitledSessionId}`), separateDraft);
	viewService.activateSelection(selected);
	assert.deepEqual((await content.captureActiveDraft())?.draft, draft);
	assert.equal(part.domNode.querySelectorAll('.ash-chat-input-part').length, 1);
	assert.equal(part.domNode.querySelector('.ash-sessions-code-page'), null);

	const retainedCodeInput = part.domNode.querySelector('.ash-chat-input-part');
	const codeView = part.domNode.querySelector('[data-conversation-kind="code"]')!;
	await content.setConversationKind('chat');
	const coworkView = part.domNode.querySelector('[data-conversation-kind="chat"]')!;
	assert.ok(coworkView.querySelector('.ash-chat-input-part'));
	const nativeWidget = paneServices.get(IChatWidgetService).getAllWidgets().find(widget => widget instanceof NativeChatWidget);
	assert.ok(nativeWidget instanceof NativeChatWidget);
	assert.equal(nativeWidget.domNode.closest('[role="region"]')?.getAttribute('aria-label'), selected.session.title);
	assert.equal(nativeWidget.domNode.getAttribute('role'), null);
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	assert.equal(nativeWidget.domNode.querySelector('.ash-chat-transcript-viewport')?.getAttribute('aria-busy'), 'false');
	assert.equal(workspaceChangesReads, 0, 'The Chat composer must not ask Git for the window workspace');
	assert.equal(coworkView.querySelector('.ash-chat-changes-pill:not([hidden])'), null);
	assert.equal(coworkView.querySelector('[data-action-id="ash.chat.input.agent"]'), null);
	assert.ok(coworkView.querySelector('.ash-chat-input-container .ash-chat-input-model-action'));
	assert.equal(coworkView.querySelector('.ash-chat-input-footer .ash-chat-input-model-action'), null);
	assert.equal(coworkView.querySelector('.ash-chat'), null);
	assert.deepEqual((await content.captureActiveDraft())?.draft, draft);
	assert.equal(codeView, coworkView);
	assert.equal(codeView.isConnected, true);
	assert.equal(part.domNode.querySelectorAll('.ash-sessions-chat-grid').length, 1);
	assert.equal(part.domNode.querySelectorAll('.ash-sessions-chat-slot').length, 1);
	const retainedCoworkInput = coworkView.querySelector('.ash-chat-input-part');
	content.appendToDraft('Continue the presentation in Cowork');
	const coworkDraft = (await content.captureActiveDraft())!.draft;
	const preparing = new DeferredPromise<[]>();
	const acquiring = assert.rejects(content.acquireContext(() => preparing.p), isCancellationError);
	const switching = content.setConversationKind('code');
	// An unfinished attachment cannot hold up switching or discard the latest input.
	content.appendToDraft('Keep the latest text while switching');
	await switching;
	assert.equal(nativeWidget.isDisposed, false);
	await acquiring;
	await preparing.complete([]);
	assert.equal(part.domNode.querySelector('.ash-chat-input-part'), retainedCodeInput);
	const latestDraft = { ...coworkDraft, text: `${coworkDraft.text}\n\nKeep the latest text while switching` };
	assert.deepEqual((await content.captureActiveDraft())?.draft, latestDraft);
	assert.deepEqual(readNewChatDraftState(storage, `untitled:${selected.session.untitledSessionId}`), latestDraft);
	const transferred = await content.captureActiveDraft();
	transferred!.clear();
	await content.setConversationKind('chat');
	assert.equal(coworkView.querySelector('.ash-chat-input-part'), retainedCoworkInput);
	assert.equal(await content.captureActiveDraft(), undefined);
	assert.equal(coworkView.querySelectorAll('.ash-native-chat-attachment').length, 0);
	const gridElement = part.domNode.querySelector('.ash-sessions-chat-grid');
	content.restoreDraft(draft);
	await Promise.all([content.setConversationKind('code'), content.setConversationKind('chat'), content.setConversationKind('code')]);
	assert.equal(part.domNode.querySelector('.ash-sessions-chat-grid'), gridElement);
	assert.equal(part.domNode.querySelector('[data-conversation-kind="code"]'), codeView);
	assert.equal(part.domNode.querySelector('.ash-chat-input-part'), retainedCodeInput);
	assert.deepEqual((await content.captureActiveDraft())?.draft, draft);
	assert.equal(await content.didActiveCodeHistoryFail(), false);

	failPopupLayout = true;
	await assert.rejects(commands.executeCommand('sessions.openInNewWindow', selected), popupLayoutError);
	assert.equal(openedPopups.length, 1);
	const failedPopup = openedPopups[0]!;
	assert.equal(hosts.getHostOfWindow(failedPopup.id), undefined);
	assert.equal(failedPopup.document.body.childElementCount, 0);
	assert.throws(() => titleService.getPart(failedPopup.document.body), /no titlebar registered/);
	assert.equal(part.domNode.querySelector('.ash-chat-detached-chat'), null);
	assert.equal(part.domNode.querySelector('.ash-chat-input-part'), retainedCodeInput);

	failPopupLayout = false;
	pendingPopup = new DeferredPromise<void>();
	const opening = commands.executeCommand('sessions.openInNewWindow', { untitledSessionId: selected.session.untitledSessionId });
	const duplicate = commands.executeCommand('sessions.openInNewWindow', selected);
	await Promise.resolve();
	assert.equal(openedPopups.length, 2);
	await pendingPopup.complete();
	pendingPopup = undefined;
	await Promise.all([opening, duplicate]);
	const draftPopup = openedPopups[1]!;
	const draftHost = hosts.getHostOfWindow(draftPopup.id);
	assert.equal(draftHost?.kind, 'chatWindow');
	assert.deepEqual(draftHost.selection.get(), selected);
	assert.equal(draftPopup.document.querySelector('.ash-chat-input-part'), retainedCodeInput);
	assert.equal(draftPopup.focusCount, 1);
	await commands.executeCommand('sessions.openInNewWindow', selected);
	assert.equal(openedPopups.length, 2);
	assert.equal(draftPopup.focusCount, 2);
	draftPopup.close();
	assert.equal(hosts.getHostOfWindow(draftPopup.id), undefined);
	assert.equal(draftPopup.document.querySelector('.ash-chat-input-part'), null);
	assert.equal(part.domNode.querySelector('.ash-chat-input-part'), retainedCodeInput);
	assert.ok(retainedCodeInput?.contains(dom.window.document.activeElement));
	assert.deepEqual((await content.captureActiveDraft())?.draft, draft);

	const unavailable = {
		kind: 'session',
		active: {
			threadId: 'unavailable-thread',
			session: createSession({
				sessionId: 'unavailable-session',
				title: 'Unavailable Session',
				status: 'active',
				nextApprovalMode: 'manual',
				chats: [{ threadId: 'unavailable-thread', origin: { type: 'root' }, status: 'active' }],
			}),
		},
	} as const;
	const render = (...selections: SessionsViewSelection[]) => {
		const panes = selections.map(selection => {
			const pane = new SessionGridPane(SessionGridPaneKind.Slot, () => undefined);
			pane.show(selection);
			return pane;
		});
		grid.updatePanes(panes, panes[0]);
	};
	render(unavailable);
	assert.equal(await content.didActiveCodeHistoryFail(), true);

	const { session, threadId } = unavailable.active;
	const entry = { sessionId: session.sessionId, threadId };
	const publishActivity = (timestamp: number) => {
		catalog = [copySession(session, { chats: [copyChat(session.chats.get()[0]!, { updatedAt: new Date(timestamp) })] })];
		onDidChange.fire();
	};
	// An inactive window or a hidden session pane must not consume a new reply.
	const document = dom.window.document;
	let focused = false;
	Object.defineProperties(document, {
		hidden: { configurable: true, value: false },
		hasFocus: { configurable: true, value: () => focused },
	});
	try {
		publishActivity(10);
		viewService.activateSelection(unavailable, { source: 'restore' });
		assert.equal(viewService.getLastViewedAt(entry), undefined);
		focused = true;
		dom.window.dispatchEvent(new dom.window.Event('focus'));
		assert.equal(viewService.getLastViewedAt(entry), 10);
		part.setVisible(false);
		publishActivity(20);
		assert.equal(viewService.getLastViewedAt(entry), 10);
		part.setVisible(true);
		assert.equal(viewService.getLastViewedAt(entry), 20);
		publishActivity(30);
		assert.equal(viewService.getLastViewedAt(entry), 30);
	} finally {
		Reflect.deleteProperty(document, 'hidden');
		Reflect.deleteProperty(document, 'hasFocus');
	}
	await content.openInNewWindow(unavailable);
	const popup = openedPopups[2]!;
	const popupHost = hosts.getHostOfWindow(popup.id)!;
	assert.equal(popupHost.session.get(), catalog[0]);
	assert.ok(popup.window.document.querySelector('.ash-chat-auxiliary-content'));
	const auxiliaryTitlebar = titleService.getPart(popup.window.document.body);
	assert.notEqual(auxiliaryTitlebar, titleService.getPart(dom.window.document.body));
	assert.equal(popup.window.document.title, session.title.get());
	assert.ok(popup.window.document.querySelector('.ash-chat-auxiliary-titlebar [aria-label="Return to main window"]'));
	publishActivity(100);
	assert.equal(popupHost.session.get(), catalog[0]);
	assert.equal(popupHost.chat.get(), catalog[0].getChat(threadId));
	assert.equal(viewService.getLastViewedAt(entry), 30);

	popup.focused = true;
	popup.window.dispatchEvent(new popup.window.Event('focus'));
	assert.equal(hosts.getFocusedHost()?.kind, 'editor');
	assert.equal(hosts.getHostOfWindow(popup.id)?.id, popupHost.id);
	assert.equal(viewService.getLastViewedAt(entry), 100);
	publishActivity(200);
	assert.equal(viewService.getLastViewedAt(entry), 200);

	popup.focused = false;
	publishActivity(300);
	assert.equal(viewService.getLastViewedAt(entry), 200);
	popup.close();
	assert.equal(popup.window.document.querySelector('.ash-chat-auxiliary-titlebar'), null);
	assert.throws(() => titleService.getPart(popup.window.document.body), /no titlebar registered/);
	const lastViewedAfterClose = viewService.getLastViewedAt(entry);
	popup.focused = true;
	publishActivity(Date.now() + 60_000);
	assert.equal(viewService.getLastViewedAt(entry), lastViewedAfterClose);

	const chat = createSession({
		sessionId: 'compact', windowMode: 'chat', title: 'Compact Chat', status: 'active', nextApprovalMode: 'manual',
		chats: [
			{ threadId: 'original', origin: { type: 'root' }, status: 'active' },
			{ threadId: 'version', origin: { type: 'fork', parentThreadId: 'original', parentSequence: 1 }, status: 'active' },
		],
	});
	catalog = [chat];
	const retainedSelection = viewService.codeHost.selection.get();
	const openChat = (threadId: string) => commands.executeCommand('sessions.openInNewWindow', { sessionId: chat.sessionId, threadId });
	await openChat('original');
	const originalWindow = openedPopups.at(-1)!;
	const chatWindows = paneServices.get(IChatWindowService);
	const original = chatWindows.windows.get().at(-1)!;
	const originalHost = hosts.getHostOfWindow(original.windowId)!;
	assert.equal(originalHost.chat.get(), chat.getChat('original'));
	assert.equal(chatWindows.windows.get().length, 1);
	const types: string[] = [];
	const dataTransfer = { types, setData: (type: string) => types.push(type) } as unknown as DataTransfer;
	const drag = (type: string, element: Element) => {
		const event = new originalWindow.window.Event(type, { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
		element.dispatchEvent(event);
		return event.defaultPrevented;
	};
	const chatArea = original.chatPart.domNode;
	using reference = fillChatReferenceDragData(dataTransfer, LocalChatSessionUri.forSession(chat.sessionId, 'version'));
	assert.equal(drag('dragover', chatArea), true);
	assert.ok(originalWindow.document.body.classList.contains('chat-window-drop-target'));
	drag('dragover', chatArea.querySelector('.ash-chat-input-part')!);
	assert.equal(originalWindow.document.body.classList.contains('chat-window-drop-target'), false);
	assert.equal(drag('drop', chatArea), true);
	// The drop resolves in the receiving window even when another thread of the session owns the main slot.
	await commands.executeCommand('sessions.chatWindow.openChat', { session: chat, chat: chat.getChat('version') });
	assert.equal(chatWindows.windows.get().length, 1);
	assert.equal(original.chats.get().length, 2);
	assert.deepEqual(readSessionChatResource(original.chat.get()!), { sessionId: chat.sessionId, threadId: 'version', sideThread: true });
	assert.equal(hosts.getHostOfWindow(original.windowId), originalHost);
	assert.deepEqual(originalHost.selection.get(), { kind: 'session', active: { session: chat, threadId: 'version' }, sideThread: true });
	assert.equal(drag('dragover', chatArea), false);
	const groupId = original.mainPart.activeGroup.id;
	await commands.executeCommand('sessions.chatWindow.openChanges', { groupId });
	assert.deepEqual(openedChanges, [{ resource: URI.from({ scheme: 'ash-session', path: '/compact', query: 'thread=version' }).toString(), groupId }]);
	reference.dispose();
	const versionTab = original.chatPart.activeInput!;
	using searchServices = paneServices.createChild();
	using quickInput = new TestQuickInputService({ container: originalWindow.document.body });
	using picker = quickInput.createQuickPick();
	quickInput.quickAccess.show = () => picker.show();
	searchServices.registerInstance(IQuickInputService, quickInput);
	searchServices.registerInstance(IAgentWindowService, {
		async openSessionWorkspaceFile(_resource, _groupId, _isCurrent): Promise<void> { throw new Error('Unexpected main window file open'); },
	} as IAgentWindowService);
	using search = searchServices.createInstance(SessionFileSearchService);
	assert.ok(search.show({ groupId }) === picker);
	await original.chatPart.activeGroup.closeEditor(versionTab);
	assert.ok(!quickInput.currentQuickInput, 'the search belongs to the closed tab');
	assert.equal(originalHost.chat.get(), chat.getChat('original'));
	assert.equal(original.chats.get().length, 1);
	assert.equal(viewService.codeHost.selection.get(), retainedSelection);
	await openChat('version');
	const versionWindow = openedPopups.at(-1)!;
	assert.notEqual(versionWindow, originalWindow);
	assert.equal(viewService.codeHost.selection.get(), retainedSelection);
	assert.equal(originalWindow.document.querySelector('.ash-native-chat')?.getAttribute('data-thread-id'), 'original');
	assert.equal(versionWindow.document.querySelector('.ash-native-chat')?.getAttribute('data-thread-id'), 'version');
	const versionHost = hosts.getHostOfWindow(versionWindow.id)!;
	assert.equal(versionHost.chat.get(), chat.getChat('version'));
	assert.equal(originalHost.chat.get(), chat.getChat('original'));
	originalWindow.close();
	assert.equal(hosts.getHostOfWindow(original.windowId), undefined);
	await commands.executeCommand('sessions.chatWindow.openChanges', { groupId });
	assert.equal(openedChanges.length, 1, 'a closed group cannot redirect the request to a different popup');
	const focusCount = versionWindow.focusCount;
	await openChat('version');
	assert.equal(versionWindow.focusCount, focusCount + 1);
	assert.equal(chatWindows.windows.get().length, 1);
	const standalone = chatWindows.getWindow(versionWindow.id)!;
	const modalId = 'test.chatWindow.preview';
	let confirmations = 0;
	let allowReturn = false;
	using previewRegistration = EditorPanes.registerEditorPane({
		id: modalId,
		name: 'Preview',
		canOpen: value => value.resource.scheme === 'test-chat-window' ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: () => new class extends EditorPane {
			readonly id = modalId;
			constructor() { super(modalId, paneServices.get(IThemeService), storage); }
			override async setInput() { }
			override clearInput() { }
			override layout() { }
			override focus() { }
			confirmClose() { confirmations++; return allowReturn; }
		}(),
	});
	const preview = await standalone.mainPart.openEditor({ resource: URI.parse('test-chat-window:/draft') }, { ignoreError: true }, 'modalGroup');
	const beforeReturn = viewService.codeHost.selection.get();
	await commands.executeCommand('sessions.chatWindow.moveToMainWindow', { windowId: original.windowId });
	assert.equal(confirmations, 0);
	await commands.executeCommand('sessions.chatWindow.moveToMainWindow', { windowId: standalone.windowId });
	assert.equal(confirmations, 1);
	assert.equal(standalone.mainPart.activePane, preview);
	assert.equal(viewService.codeHost.selection.get(), beforeReturn);
	// Model a vetoed native close. The window keeps the view until it actually unloads.
	let closeRequests = 0;
	const closeWindow = versionWindow.window.close;
	versionWindow.window.close = () => { closeRequests++; };
	allowReturn = true;
	await chatWindows.moveToMainWindow(standalone);
	assert.equal(closeRequests, 1);
	assert.equal(hosts.getHostOfWindow(standalone.windowId), versionHost);
	assert.equal(standalone.mainPart.isModalEditorVisible, false);
	assert.equal(viewService.codeHost.selection.get(), beforeReturn);
	allowReturn = false;
	const next = await standalone.mainPart.openEditor({ resource: URI.parse('test-chat-window:/next') }, { ignoreError: true }, 'modalGroup');
	await chatWindows.moveToMainWindow(standalone);
	assert.equal(confirmations, 3);
	assert.equal(closeRequests, 1);
	assert.equal(standalone.mainPart.activePane, next);
	closeRequests = 0;
	catalog = [];
	render();
	render();
	assert.equal(closeRequests, 1);
	assert.ok(versionWindow.document.querySelector('.ash-native-chat'));
	catalog = [chat];
	render();
	catalog = [];
	render();
	assert.equal(closeRequests, 2);
	versionWindow.window.close = closeWindow;
	versionWindow.close();
	assert.equal(hosts.getHostOfWindow(standalone.windowId), undefined);
	catalog = [chat];
	await assert.rejects(openChat('missing'), /Choose a valid session/);

	const conversations = ['a', 'b', 'c', 'd'].map(id => ({
		kind: 'session' as const,
		active: {
			threadId: id,
			session: copySession(session, { sessionId: id, chats: [copyChat(session.chats.get()[0]!, { threadId: id })] }),
		},
	}));
	catalog = conversations.map(selection => selection.active.session);
	const show = (selection: typeof conversations[number]) => {
		render(selection);
		const slot = part.domNode.querySelector('.ash-sessions-chat-slot.active');
		assert.ok(slot);
		return slot;
	};
	const [firstSession, secondSession, thirdSession, fourthSession] = conversations;
	const firstSlot = show(firstSession);
	const secondSlot = show(secondSession);
	assert.ok(!firstSlot.isConnected);
	assert.equal(show(firstSession), firstSlot);
	show(thirdSession);
	show(fourthSession);
	// Three displaced sessions exceed the cache. The least recently viewed one is rebuilt.
	assert.notEqual(show(secondSession), secondSlot);
	assert.notEqual(show(firstSession), firstSlot);
	render(firstSession, secondSession);
	content.focus();
	const secondInput = part.domNode.querySelectorAll('.ash-sessions-chat-slot')[1]?.querySelector('.ash-chat-input-part');
	render(secondSession);
	assert.ok(secondInput?.contains(dom.window.document.activeElement));
	const outside = dom.window.document.createElement('button');
	dom.window.document.body.append(outside);
	outside.focus();
	render(thirdSession);
	assert.equal(dom.window.document.activeElement, outside);
	outside.remove();
	partsLifetime.dispose();
	assert.throws(() => viewService.setChatSource(ASH_CHAT_SOURCE), /not attached/);
	assert.equal(parts.isDisposed, true);
	assert.equal(part.isDisposed, true);
	assert.equal(content.isDisposed, true);
	assert.ok(nativeWidget.isDisposed);
	assert.ok(providerScopes.length && providerScopes.every(scope => scope.isDisposed));
	assert.equal(part.domNode.isConnected, false);
	assert.equal(paneServices.get(IChatWidgetService).getAllWidgets().filter(widget => widget instanceof NewChatWidget).length, 0);
});

test('Sessions draft state restores text and images while isolating Threads and workspaces', async () => {
	const ownerWindow = browserEnvironment.window as unknown as Window;
	using storage = new BrowserStorageService({ ownerWindow, workspaceId: 'workspace-a', flushInterval: 0 });
	const draft = { text: '/debug Review this', contexts: [{ id: 'image', kind: 'image', name: 'image.png', content: 'data:image/png;base64,aGVsbG8=' }, { id: 'file', kind: 'file', name: 'brief.ts', content: 'const answer = 42;', resource: 'file:///workspace/brief.ts' }] };
	writeNewChatDraftState(storage, draft, 'untitled:first');
	writeNewChatDraftState(storage, { text: '/plan Thread draft', contexts: [] }, 'thread-1');
	await storage.flush();
	using restored = new BrowserStorageService({ ownerWindow, workspaceId: 'workspace-a', flushInterval: 0 });
	assert.deepEqual(readNewChatDraftState(restored, 'untitled:first'), draft);
	assert.deepEqual(readNewChatDraftState(restored, 'thread-1'), { text: '/plan Thread draft', contexts: [] });
	assert.equal(readNewChatDraftState(restored, 'thread-2'), undefined);
	restored.switchWorkspace('workspace-b');
	assert.equal(readNewChatDraftState(restored, 'untitled:first'), undefined);
	restored.switchWorkspace('workspace-a');
	writeNewChatDraftState(restored, undefined, 'untitled:first');
	assert.equal(readNewChatDraftState(restored, 'untitled:first'), undefined);
	assert.equal(readNewChatDraftState(restored, 'thread-1')?.text, '/plan Thread draft');
});

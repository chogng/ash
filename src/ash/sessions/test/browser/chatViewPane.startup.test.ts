import { ISessionDraftsService, SessionDraftsService } from '../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { createDraftSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { IDocsService } from '../../contrib/docs/common/docs.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IChatService, type ModelCatalogEntry, type SlashCommandDefinition, type ThreadRead, type ThreadSubscription, type ThreadTranscriptUpdateEnvelope, type ThreadUpdateEnvelope } from '../../../workbench/services/chat/common/chatService.js';
import { IAgentSessionsService } from '../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { ChatHistoryModel } from '../../../workbench/contrib/sessions/browser/chatView/chatHistoryModel.js';
import { registerTestEditorWindowChatPart } from '../../../workbench/contrib/sessions/test/browser/testEditorWindowNavigation.js';
import { IFileService } from '../../../platform/files/common/files.js';
import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { emptyEditorGroupsService } from '../../../workbench/test/common/testWorkbenchContextKeys.js';
import { IChatWindowService } from '../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { registerCodeEditorServices } from '../../../editor/test/browser/testCodeEditor.js';
import { IChatWidgetService } from '../../../workbench/contrib/chat/browser/chat.js';
import { ChatWidgetService } from '../../../workbench/contrib/chat/browser/widget/chatWidgetService.js';
import { IImageEditorService } from '../../../workbench/services/imageEditor/common/imageEditorService.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ImageEditorService } from '../../../workbench/services/imageEditor/browser/imageEditorService.js';
import { ISessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { TestConfigurationFiles } from '../../../workbench/services/configuration/test/common/testServices.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IAgentVoiceService, NullAgentVoiceService } from '../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IArtifactCatalogService } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService, createTestDocsService } from '../common/testArtifactCatalogService.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../../platform/agentHost/common/appServerApi.js';
import { ActionWidgetService, IActionWidgetService } from '../../../platform/actionWidget/browser/actionWidget.js';
import { createTestEditorServices } from '../../../workbench/test/common/testEditorServices.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../workbench/test/common/testEditorService.js';
import { errorHandler } from '../../../base/common/errors.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import { ILanguageModelToolsService } from '../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import { registerTestVoiceInputServices } from '../../../workbench/test/common/testDictationServices.js';
import { constObservable, observableValue } from '../../../base/common/observable.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';

import { JSDOM } from 'jsdom';
import { IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { registerTestChatWindowParts } from '../../../workbench/contrib/chatWindow/test/browser/chatWindowTestServices.js';
import type { IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { type IMenu, IMenuService } from '../../../platform/actions/common/actions.js';
import { IContextViewService, IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { Position, IWorkbenchLayoutService, type WorkbenchPartId, type WorkbenchPartVisibilityChangeEvent } from '../../../workbench/services/layout/browser/layoutService.js';
import type { ApprovalMode, IActiveSessionThread, ISession, ISessionComposerState, ModelRef, SessionId, ThreadId } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService, type SessionsManagementState } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } from '../../../platform/dictation/common/dictation.js';
import { ISpeechService } from '../../../workbench/contrib/speech/common/speechService.js';
import { SpeechService } from '../../../workbench/contrib/speech/browser/speechService.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	InputEvent: browserEnvironment.window.InputEvent,
	KeyboardEvent: browserEnvironment.window.KeyboardEvent,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { SessionChatViewPane } = await import('../../../workbench/contrib/sessions/browser/agentsView/sessionChatViewPane.js');
await import('../../../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.js');
await import('../../../workbench/contrib/chat/browser/chat.contribution.js');
const { ContextViewService } = await import('../../../platform/contextview/browser/contextViewService.js');
const { BrowserLayoutService } = await import('../../../platform/layout/browser/layoutService.js');

suiteTeardown(() => browserEnvironment.window.close());

test('opens a local Chat conversation before the backend session request settles', () => {
	const document = browserEnvironment.window.document;
	const escaped: unknown[] = [];
	using errors = toDisposable(errorHandler.addListener(error => escaped.push(error)));
	const sessionService = new PendingSessionService();
	using layoutService = new VisibleAuxiliarybarLayoutService({ root: document.body });
	using contextViewService = new ContextViewService(document.body);
	using services = createTestEditorServices();
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerInstance(IKeybindingService, {
		_serviceBrand: undefined,
		inChordMode: false,
		onDidUpdateKeybindings: Event.None,
		getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		registerSchemaContribution: () => toDisposable(() => { }),
		resolveKeybinding: () => { throw new Error('Shortcut dispatch is outside this startup fixture'); },
		resolveUserBinding: () => undefined,
		lookupKeybindings: () => [],
		lookupKeybinding: () => undefined,
	});
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	services.registerSingleton(IImageEditorService, () => new class extends ImageEditorService { async capture(): Promise<never> { throw new Error('Image capture is outside this fixture'); } }());
	services.registerSingleton(IChatWidgetService, () => services.createInstance(ChatWidgetService));
	services.registerInstance(ILifecycleService, { onWillShutdown: Event.None } as unknown as ILifecycleService);
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, focusActiveEditor() { }, openEditor: async () => { } });
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
	services.registerSingleton(IActionWidgetService, () => services.createInstance(ActionWidgetService));
	services.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	services.registerInstance(IAgentVoiceService, NullAgentVoiceService);
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: false }) } as unknown as IDialogService);
	services.registerSingleton(ISpeechService, () => services.createInstance(SpeechService));
	services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
	registerTestVoiceInputServices(services);
	const chat = unavailableChatService();
	services.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		createNewConversation: () => { throw new Error('Unexpected draft creation'); },
		revision: 0,
		getConversations: () => [], getActiveConversation: () => undefined,
		captureActiveDraft: async () => undefined, appendToActiveDraft: () => { },
		startVoiceConversation: async () => { throw new Error('Voice is outside this startup fixture'); },
		openConversation: async () => { throw new Error('Navigation is outside this startup fixture'); },
	});
	services.registerInstance(ILanguageModelsService, chat);
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IAppServerSkillApi, { _serviceBrand: undefined, onDidChangeSkills: Event.None, readTextResource: async () => { throw new Error('No Skill body in this test fixture'); }, list: () => new Promise(() => { }), read: () => new Promise(() => { }), registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: () => new Promise(() => { }) });
	services.registerInstance(IContextViewService, contextViewService);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IMenuService, emptyMenuService());
	services.registerInstance(IContextMenuService, {} as IContextMenuService);
	using files = new TestConfigurationFiles();
	registerCodeEditorServices(services);
	using viewServices = services.createChild();
	viewServices.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());
	viewServices.registerInstance(ISessionProviderScopeService, {} as ISessionProviderScopeService);
	viewServices.registerInstance(IChatService, chat);
	viewServices.registerInstance(ISessionsManagementService, sessionService);
	registerTestEditorWindowChatPart(viewServices);
	using parts = new DisposableStore();
	registerTestChatWindowParts(parts, viewServices, document.body, {} as IAuxiliaryWindowService);
	viewServices.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
	if (!viewServices.has(IDocsService)) viewServices.registerInstance(IDocsService, createTestDocsService());
	viewServices.registerInstance(IWorkbenchLayoutService, layoutService);
	viewServices.registerInstance(IViewsService, {} as IViewsService);
	viewServices.registerInstance(IFileService, files);
	viewServices.registerInstance(IEditorGroupsService, emptyEditorGroupsService);
	viewServices.registerInstance(ISessionGroupsService, { getGroups: () => [], onDidChange: Event.None } as unknown as ISessionGroupsService);
	viewServices.registerSingleton(ISessionsListModelService, () => viewServices.createInstance(SessionsListModelService));
	viewServices.registerSingleton(ISessionDraftsService, () => viewServices.createInstance(SessionDraftsService, undefined, constObservable(false)));
	viewServices.registerSingleton(IAgentSessionsService, () => viewServices.createInstance(ChatHistoryModel));
	viewServices.registerInstance(IChatWindowService, {
		_serviceBrand: undefined,
		registerProvider: () => toDisposable(() => { }),
		open: async () => { throw new Error('Unexpected chat window'); },
		moveEditorGroup: async () => { throw new Error('Unexpected editor window'); },
		getWindow: () => undefined,
		windows: constObservable([]),
		activeWindow: undefined,
		hasWindowsToRestore: false,
		openNewChat: async () => { throw new Error('Unexpected chat window'); },
		pickChat: () => { throw new Error('Unexpected chat window'); },
		restoreWindows: async () => { },
		moveToMainWindow: async () => { throw new Error('Unexpected chat window'); },
	});
	using view = viewServices.createInstance(SessionChatViewPane, document.body, { id: 'workbench.chat', title: 'Chat' });
	view.setVisible(true);

	assert.deepEqual(escaped, []);
	assert.equal(sessionService.untitledSessions.length, 1);
	assert.equal(view.element.querySelectorAll('.ash-chat[data-untitled-session-id]').length, 1);
	assert.equal(view.element.querySelector<HTMLElement>('.ash-chat-view-empty')?.hidden, true);

	const sessions = () => view.element.querySelector('.ash-agent-sessions-control');
	assert.equal(sessions(), null);
	view.setVisible(false);
	view.toggleSessionsSidebar({ visible: true });
	assert.equal(sessions(), null);
	view.setVisible(true);
	const list = sessions();
	assert.ok(list);
	view.toggleSessionsSidebar({ visible: false });
	view.toggleSessionsSidebar({ visible: true });
	assert.equal(sessions(), list);
	assert.equal(sessionService.untitledSessions.length, 1);
	assert.deepEqual(escaped, []);
});

class PendingSessionService implements ISessionsManagementService {
	declare readonly _serviceBrand: undefined;
	getSessions() { return []; }
	getSession() { return undefined; }
	readonly pendingArchives = observableValue<ReadonlySet<string>>(this, new Set());
	readonly navigationRevision = 0;
	readonly primaryCatalogReady = false;
	private readonly _onDidChange = new Emitter<void>();
	private readonly pendingInitialization = new Promise<void>(() => { });
	private _untitledSessions: readonly ISessionComposerState[] = [];
	private _activeUntitledSessionId: string | undefined;

	readonly onDidChange = this._onDidChange.event;
	readonly onDidChangeSessions = Event.None;
	getDraftSession() { return undefined; }
	getSessionForChatResource() { return undefined; }

	createNewChatInSession(): never { throw new Error('Unexpected chat'); }
	sendRequest(): never { throw new Error('Unexpected request'); }
	readonly onDidReplaceSession = Event.None;
	readonly onWillSendRequest = Event.None;
	readonly onDidStartSession = Event.None;
	readonly onDidRunSessionAction = Event.None;
	readonly onDidDeleteSession = Event.None;
	private readonly targets = observableValue<ReadonlyMap<string, { readonly sessionId: SessionId; readonly threadId: ThreadId; }>>(this, new Map());
	getSessionReplacement(id: string) { return this.targets.get().get(id); }
	getReplacedDraft() { return undefined; }
	readonly sessions: readonly ISession[] = [];
	readonly active: IActiveSessionThread | undefined = undefined;
	readonly state: SessionsManagementState = 'loading';
	readonly error: string | undefined = undefined;

	get untitledSessions(): readonly ISessionComposerState[] { return this._untitledSessions; }
	get activeUntitledSession(): ISessionComposerState | undefined {
		return this._untitledSessions.find((session) => session.untitledSessionId === this._activeUntitledSessionId);
	}

	whenDirectoriesReady(): Promise<void> { return Promise.resolve(); }

	initialize(): Promise<void> { return this.pendingInitialization; }
	refresh(): Promise<void> { return this.initialize(); }
	async readCatalog(): Promise<ISession | undefined> { return undefined; }
	listAgents(): Promise<readonly import('../../../workbench/services/chat/common/chatService.js').ChatAgent[]> { return Promise.resolve([]); }
	registerThreadRequestHandler(): never { throw new Error('Unexpected project Bot registration'); }
	async prepareThread(): Promise<void> { throw new Error('Unexpected thread preparation'); }
	openThread(_sessionId: SessionId, _threadId: ThreadId): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }

	selectThread(_sessionId: SessionId, _threadId: ThreadId): void { }
	interruptThread(_sessionId: SessionId, _threadId: ThreadId): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }

	createNewSession(title = 'New Chat') {
		const session = { untitledSessionId: `untitled-${this._untitledSessions.length + 1}`, title, model: undefined, agent: undefined, workspace: { type: 'current' as const } };
		this._untitledSessions = [session, ...this._untitledSessions];
		this._activeUntitledSessionId = session.untitledSessionId;
		this._onDidChange.fire();
		return createDraftSession(session);
	}

	async resolveNewSessionTarget() { return { providerId: 'test', workspace: { type: 'current' as const } }; }

	selectUntitledSession(untitledSessionId: string): void { this._activeUntitledSessionId = untitledSessionId; }
	restoreUntitledSession(session: ISessionComposerState): void { this._untitledSessions = [session, ...this._untitledSessions]; }
	discardUntitledSession(_untitledSessionId: string): void { }
	canEditUntitledSessionContext(): boolean { return false; }
	setUntitledSessionCreationKind(): never { throw new Error('Unexpected artifact draft edit'); }
	setUntitledSessionCreationDocument(): never { throw new Error('Unexpected artifact draft edit'); }
	setUntitledSessionModel(_untitledSessionId: string, _model: ModelRef): void { }
	setUntitledSessionDefaultModel(_untitledSessionId: string, _model: ModelRef | undefined): void { }
	setUntitledSessionReasoningEffort() { }
	setUntitledSessionAgent(_untitledSessionId: string, _agent: import('../../../workbench/services/chat/common/chatService.js').ChatAgent | undefined): void { }
	setUntitledSessionProject(): never { throw new Error('Unexpected draft project edit'); }
	setUntitledSessionWorkspace(): void { throw new Error('Unexpected workspace edit'); }
	async resolveUntitledSessionWorkspace(): Promise<undefined> { return undefined; }
	invalidatePreparedThread(): void { throw new Error('Unexpected missing thread'); }
	cancelUntitledSessionPreparation(): void { throw new Error('Unexpected preparation cancellation'); }
	materializeUntitledSession(_untitledSessionId: string): Promise<IActiveSessionThread> { return Promise.reject(new Error('Backend is unavailable')); }
	promoteUntitledSession(_untitledSessionId: string, _active: IActiveSessionThread): void { }
	completeBackgroundSend(): never { throw new Error('Unexpected background send'); }
	ensureActiveThread(): Promise<IActiveSessionThread> { return Promise.reject(new Error('Backend is unavailable')); }
	startNewSession(_title?: string): Promise<IActiveSessionThread> { return Promise.reject(new Error('Backend is unavailable')); }
	stopSession(_sessionId: SessionId): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	archiveSession(_sessionId: SessionId): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	archiveChat(): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	renameSession(): Promise<never> { return Promise.reject(new Error('Backend is unavailable')); }
	deleteSession(): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	unarchiveSession(_sessionId: SessionId): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	setModel(_model: ModelRef): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
	setNextApprovalMode(_sessionId: SessionId, _approvalMode: ApprovalMode): Promise<void> { return Promise.reject(new Error('Backend is unavailable')); }
}

class VisibleAuxiliarybarLayoutService extends BrowserLayoutService implements IWorkbenchLayoutService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChangePartVisibility = this._register(new Emitter<WorkbenchPartVisibilityChangeEvent>());

	readonly onDidChangePartVisibility = this._onDidChangePartVisibility.event;
	setLayoutStyle(): void { }

	isPartVisible(partId: WorkbenchPartId): boolean { return partId === 'chat'; }
	isEditorHiddenByChat(): boolean { return false; }
	setEditorHiddenByChat(): void { }
	hasFocus(): boolean { return false; }
	getVisibleNeighborPart(): undefined { return undefined; }
	readonly onDidChangeAuxiliaryBarMaximized = Event.None;
	isAuxiliaryBarMaximized(): boolean { return false; }
	toggleMaximizedAuxiliaryBar(): void { }
	setAuxiliaryBarMaximized(): boolean { return false; }
	readonly onDidChangePanelPosition = Event.None;
	getPanelPosition(): Position { return Position.BOTTOM; }
	getSideBarPosition(): Position { return Position.LEFT; }
	setPanelPosition(): void { }
	isPanelMaximized(): boolean { return false; }
	toggleMaximizedPanel(): void { }
	showPart(_partId: WorkbenchPartId): void { }
	hidePart(_partId: WorkbenchPartId): void { }
	getPartSize(_partId: WorkbenchPartId) { return { width: 0, height: 0 }; }
	setPartSize(_partId: WorkbenchPartId, _dimension: { readonly width: number; readonly height: number; }): void { }
}

function unavailableChatService(): IChatService & ILanguageModelsService {
	const pending = new Promise<never>(() => { });
	const neverEvent = <T>(): Event<T> => () => toDisposable(() => { });
	return {
		_serviceBrand: undefined,
		rewriteRequest: async () => { throw new Error('Unexpected request rewrite'); },
		renameThread: async () => { throw new Error('Unexpected rename'); },
		configureAdvisor: async () => { },
		consultAdvisor: async () => { },
		readContextUsage: async () => { throw new Error('No active Thread'); },
		readAdvisorDefault: async () => null,
		saveAdvisorDefault: async () => { },
		onDidSubmitRequest: () => toDisposable(() => { }),
		onDidRunThreadAction: Event.None,
		onDidChangeSession: neverEvent<{ sessionId: string; agentTreeChanged: boolean; }>(),
		getInteractionOffer: () => undefined, onDidChangeInteractionOffer: Event.None, onDidUpdateThread: neverEvent<ThreadUpdateEnvelope>(),
		onDidUpdateThreadTranscript: neverEvent<ThreadTranscriptUpdateEnvelope>(),
		onDidUpdateGoal: neverEvent<import('../../../workbench/services/chat/common/chatService.js').ThreadGoalUpdate>(),
		onDidBecomeReady: neverEvent<void>(),
		onDidChangeModels: neverEvent<void>(),
		onDidChangeQueue: neverEvent<void>(),
		onDidUpdateTurnChanges: neverEvent<import('../../../platform/agentHost/common/agentTurnChanges.js').TurnChangesUpdate>(),
		discoverProviderModels: () => pending,
		listModels: () => pending as Promise<readonly ModelCatalogEntry[]>,
		getDefaultNewChatModel: () => undefined,
		rememberSelectedModel: async () => { },
		readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
		readModelDefaults: async () => ({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }),
		saveReasoningEffort: async () => { },
		listModelCatalog: () => pending as Promise<readonly ModelCatalogEntry[]>,
		listModelProviders: () => pending,
		readProviderSubscriptionQuota: () => pending,
		setProviderSubscriptionReuse: () => pending,
		setModelPreferences: async () => { },
		readApprovalReviewModel: async () => ({ type: 'automatic' }),
		setApprovalReviewModel: async () => { },
		listCustomModelProviders: async () => [],
		removeCustomModelProvider: async () => { },
		saveCustomModelProvider: async () => { },
		testProviderConnection: async () => ({ type: 'passed', modelIds: [] }),
		runModelDiagnostics: async () => undefined,
		testProviderModel: async () => ({ type: 'passed' }),
		setModelProviderApiKey: () => pending as Promise<void>,
		removeModelProviderApiKey: async () => { },
		listAdvisorModels: () => pending as Promise<readonly ModelCatalogEntry[]>,
		refreshModels: () => pending as Promise<readonly ModelCatalogEntry[]>,
		isModelVisible: () => true,
		setModelVisible: () => pending as Promise<void>,
		listSlashCommands: () => pending as Promise<readonly SlashCommandDefinition[]>,
		readCheckpoints: async () => [],
		readHistoryState: async () => ({ sequence: 0, canUndo: false, canRedo: false }),
		moveHistory: async () => { throw new Error('History is not configured in this fixture'); },
		restoreCheckpoint: async () => { throw new Error('Checkpoint restore is not configured in this fixture'); },
		readThread: (_sessionId: SessionId, _threadId: ThreadId) => pending as Promise<ThreadRead>,
		subscribeThread: (_sessionId: SessionId, _threadId: ThreadId, _afterSequence: number) => pending as Promise<ThreadSubscription>,
		unsubscribeThread: (_sessionId: SessionId, _threadId: ThreadId) => pending as Promise<void>,
		askInline: async () => { throw new Error('Unexpected inline question in this fixture'); },
		startReview: async () => { throw new Error('Unexpected review in this fixture'); },
		startTurn: () => pending as Promise<void>,
		queueTurn: () => pending as Promise<void>,
		readQueue: () => pending,
		getPendingRequests: async () => { throw new Error('Unexpected queue operation'); },
		pausePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		resumePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		movePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		editPendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		removePendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		steerPendingRequest: async () => { throw new Error('Unexpected queue operation'); },
		sendPendingRequestImmediately: async () => { throw new Error('Unexpected queue operation'); },
		compactContext: () => pending as Promise<void>,
		steerTurn: () => pending as Promise<void>,
		interruptTurn: () => pending as Promise<void>,
		resolveInteraction: () => pending as Promise<void>,
		listTurnChanges: () => pending,
		readThreadChanges: () => pending,
		readThreadChangeFile: () => pending,
		readTurnChange: () => pending,
		readTurnChangeFile: () => pending,
		generateTurnChangeMessage: () => pending,
		updateTurnChangeDraft: () => pending,
		prepareTurnCommit: () => pending,
		readTurnCommit: () => pending,
		readTurnCommitFile: () => pending,
		commitTurnChange: () => pending,
		discardThreadChanges: () => pending,
	};
}

function emptyMenuService(): IMenuService {
	const menu = Object.assign(toDisposable(() => { }), {
		onDidChange: () => toDisposable(() => { }),
		getActions: () => [],
		flushChanges: () => false,
	}) satisfies IMenu;
	return {
		_serviceBrand: undefined,
		createMenu: () => menu,
		getMenuActions: () => [],
		getMenuContexts: () => new Set<string>(),
		resetHiddenStates() { },
	};
}

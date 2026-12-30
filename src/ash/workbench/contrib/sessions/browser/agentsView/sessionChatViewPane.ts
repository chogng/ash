import { getSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ChatViewSessionsListProvider } from './chatViewSessionsList.js';
import { IAgentsChatPartService } from './agentsChatPart.js';
import { AgentsChatPartEditors } from './agentsChatPartEditors.js';
import { SPLIT_CHAT_DOWN, SPLIT_CHAT_RIGHT } from './agentsChatPartActions.js';
import { parseEditorWorkingSet, type EditorWorkingSet } from '../../../../services/editor/common/editorWorkingSet.js';
import { type ISessionBinding, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { logSessionHistoryBinding } from '../sessionOpenTelemetryService.js';
import { ISessionsListModelService } from '../sessionsListModelService.js';
import { ISessionProviderScopeService } from '../sessionProviderScope.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import type { ChatChangesStatistics } from '../../../chat/browser/widget/input/chatInput.js';
import { ChatViewPane, type IChatViewPaneEntry } from '../../../chat/browser/widgetHosts/viewPane/chatViewPane.js';
import { DisposableMap, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import type { IQuickChatSession, IChatWidgetViewOptions } from '../../../chat/browser/chat.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { IChatWindowService, type IChatWindowContent, type IChatWindowMount } from '../../../chatWindow/browser/chatWindow.js';
import { getSessionChatResource, getSessionChatWindowChoices, readSessionChatResource, SessionsChatWindowProvider } from '../sessionsChatWindowProvider.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { isRecord } from '../../../../../base/common/types.js';
import { readUntitledSession } from '../../../../services/sessions/browser/sessionGridState.js';
import { setDisposableOwner, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IViewPaneOptions } from '../../../../browser/parts/views/viewPane.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IChatService } from '../../../../services/chat/common/chatService.js';
import { getMainChat, type IActiveSessionThread, type IChat, type ISession, type ISessionComposerState, type ThreadId } from '../../../../services/sessions/common/session.js';
import { ChatWidget, resolveMarkdownWorkspaceResource } from '../../../chat/browser/widget/chatWidget.js';
import { Dimension, h } from '../../../../../base/browser/dom.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { URI } from '../../../../../base/common/uri.js';
import { extUri } from '../../../../../base/common/resources.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createSessionItemActions, createSessionWorkspaceActions } from '../views/sessionsListActions.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../common/newChatDraftState.js';
import { localize } from '../../../../../nls.js';
import { ChatWidgetModel, type ChatWidgetSelection } from '../chat/chatWidgetModel.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { ForkConversationActionId } from '../../../chat/browser/actions/chatForkActions.js';
import { GroupDirection, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CHAT_VIEW_CONTAINER_ID } from '../../../chat/common/chat.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { createTurnMultiDiffEditorInput } from '../turnMultiDiffSource.js';
import { CHAT_HISTORY_VIRTUALIZE_FROM } from '../chat/chatPresentation.js';
import { SessionArtifacts } from '../chat/sessionArtifacts.js';

let chatPaneInstanceId = 0;
const chatHistoryVirtualizeFrom = constObservable(CHAT_HISTORY_VIRTUALIZE_FROM);

/**
 * Retains opened conversations across the tab row, session list and split Chat groups.
 *
 * Each opened untitled or durable Session owns one retained ChatWidget. Thread
 * selection remains internal to durable panes, while untitled sessions
 * materialize when sent or organized through their item actions.
 */
export class SessionChatViewPane extends ChatViewPane<ChatWidgetModel> {
	private readonly chatService: IChatService;
	private readonly sessionService: ISessionsManagementService;
	private readonly contextMenuService: IContextMenuService;
	private readonly restoredThreadIds = new Map<string, ThreadId>();
	private readonly panes = new Map<string, ChatWidget<ChatWidgetModel>>();
	private readonly paneScopes = this._register(new DisposableMap<ChatWidget<ChatWidgetModel>, DisposableStore>());
	private initialUntitledSessionId: string | undefined;
	private viewDisposed = false;
	private restoringViewState = true;
	private failedSelectionRevision: number | undefined;
	private readonly detachedPanes = new Map<ChatWidget<ChatWidgetModel>, { readonly mount: IChatWindowMount; readonly placeholder: HTMLElement; readonly titleId: string; readonly visible: boolean; }>();
	private readonly embeddedChats = new Map<ChatWidget<ChatWidgetModel>, { readonly session: IQuickChatSession; readonly titleId: string; visible: boolean; }>();
	private readonly embeddedOptions = new Map<string, IChatWidgetViewOptions>();
	private readonly sessionsReady: Promise<void>;
	private readonly groupedEditors = this._register(new MutableDisposable<AgentsChatPartEditors>());
	private readonly saveGroups = this._register(new RunOnceScheduler(() => this.saveViewState(), 50));
	private restoredGroups: EditorWorkingSet | undefined;
	readonly selectedChatBinding = observableValue<ISessionBinding | undefined>(this, undefined);

	constructor(
		container: HTMLElement,
		options: IViewPaneOptions,
		@IChatService chatService: IChatService,
		@ISessionsManagementService sessionService: ISessionsManagementService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService commandService: ICommandService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IFileService private readonly fileService: IFileService,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@INotificationService notifications: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService private readonly storage: IStorageService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IChatWindowService private readonly chatWindows: IChatWindowService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorGroupsService editorGroups: IEditorGroupsService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IEditorService editorService: IEditorService,
		@ISessionProviderScopeService private readonly providerScopes: ISessionProviderScopeService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@IViewsService viewsService: IViewsService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@ISessionHostService private readonly hosts: ISessionHostService,
		@IAgentsChatPartService chatPart: IAgentsChatPartService,
	) {
		super(container, options, commandService, layoutService, instantiationService, configuration, notifications, lifecycleService, contextKeyService, editorGroups, viewsService, editorService);
		this.chatService = chatService;
		this.sessionService = sessionService;
		this.contextMenuService = contextMenuService;
		this._register(chatPart.attach(this));
		const refreshAgentChoices = this._register(new RunOnceScheduler(() => {
			for (const pane of this.panes.values()) void pane.model.refreshAgentChoices();
		}, 100));
		this._register(workspace.onDidChangeWorkspace(() => refreshAgentChoices.schedule()));
		this._register(this.fileService.onDidChangeFiles(event => {
			if (workspace.getWorkspace().folders.some(folder => event.affects(URI.joinPath(folder.uri, '.ash', 'agents')))) {
				refreshAgentChoices.schedule();
			}
		}));
		this._register(this.chatWindows.registerProvider(new SessionsChatWindowProvider(
			this.sessionService, this.hosts, this.panes, pane => pane.model.selectedSession, pane => this.getChatWindowContent(pane),
			async resource => {
				await this.sessionsReady;
				if (this.viewDisposed) return;
				const target = readSessionChatResource(resource);
				if (!target) return;
				if ('draftId' in target) {
					this.syncSessions(`untitled:${target.draftId}`);
					return;
				}
				const session = getSessionById(this.sessionService, target.sessionId);
				const chat = session?.getChat(target.threadId);
				if (!session || session.isArchived.get() || !chat || chat.isArchived.get() !== false) return;
				const id = sessionPaneIdFromId(target.sessionId);
				const pane = this.panes.get(id);
				// The IDE retains one conversation pane per session. A detached pane keeps its chosen thread.
				if (pane && this.detachedPanes.has(pane) && pane.threadId !== chat.threadId) return;
				this.restoredThreadIds.set(id, chat.threadId);
				this.syncSessions(id);
				const prepared = this.panes.get(id);
				if (prepared && prepared.threadId !== chat.threadId) await prepared.model.selectThread({ session, threadId: chat.threadId });
			},
			() => getSessionChatWindowChoices(this.sessionService, false),
		)));
		this.initializeSessionsControl(() => { this.sessionService.createNewSession(); }, parent => {
			const provider = instantiationService.createInstance(ChatViewSessionsListProvider);
			return provider.create(parent, selection => this.openInNewWindow(selection));
		}, preserveFocus => {
			const focusChat = !this.sessionsSideBySide || !preserveFocus;
			this.hideSessionsAfterSelection();
			if (focusChat) this.focus();
		});
		const storedSelection = storage.get('chat.viewState', StorageScope.WORKSPACE);
		const restored = this.restoreViewState(storedSelection);
		let restoringRevision = sessionService.navigationRevision;
		this._register(sessionService.onDidChange(() => {
			this.syncSessions();
			if (!this.restoringViewState && this.failedSelectionRevision !== sessionService.navigationRevision) this.failedSelectionRevision = undefined;
			this.saveViewState();
		}));
		this._register(storage.onWillSaveState(() => this.saveViewState()));
		this._register(this.onDidChangeBodyVisibility(visible => {
			if (!visible) return;
			const restoringInitialSelection = this.restoringViewState && sessionService.navigationRevision === restoringRevision;
			this.ensureConversationForVisibleChat();
			// The draft created on first reveal must not supersede the stored conversation.
			if (restoringInitialSelection) restoringRevision = sessionService.navigationRevision;
		}));
		this._register(toDisposable(() => {
			this.viewDisposed = true;
			this.selectedChatBinding.set(undefined, undefined);
			for (const mount of this.embeddedChats.values()) { mount.session.dispose(); }
			for (const { mount } of this.detachedPanes.values()) mount.close();
			for (const pane of this.panes.values()) pane.dispose();
			this.paneScopes.clearAndDisposeAll();
			this.panes.clear();
		}));
		this.updateSessionsLayout();
		this.syncSessions();
		const restoring = sessionService.initialize().then(async () => {
			if (this.viewDisposed) return;
			if (restored && sessionService.navigationRevision === restoringRevision) {
				const opening = sessionService.openThread(restored.sessionId, restored.threadId);
				restoringRevision = sessionService.navigationRevision;
				await opening;
				if (this.viewDisposed) return;
			}
			this.restoringViewState = false;
			if (sessionService.navigationRevision !== restoringRevision) this.failedSelectionRevision = undefined;
			this.discardInitialUntitledSessionWhenDurableChatExists();
			this.ensureConversationForVisibleChat();
			if (this.restoredGroups) {
				this.createEditorGroups(this.restoredGroups);
				this.restoredGroups = undefined;
				this.syncSessions();
			}
			this.saveViewState();
		}).catch(error => {
			if (this.viewDisposed) return;
			this.restoringViewState = false;
			this.failedSelectionRevision = storedSelection && sessionService.navigationRevision === restoringRevision ? restoringRevision : undefined;
			this.saveViewState();
			this.notifications.error(localize('chat.selection.restoreFailed', 'Could not restore the Chat selection: {0}', String(error)));
		});
		void this.getProgressIndicator().showWhile(restoring, 150);
		this.sessionsReady = restoring;
	}

	public async restoreChatWindows(): Promise<void> {
		await this.sessionsReady;
		if (!this.viewDisposed) await this.chatWindows.restoreWindows();
	}

	protected override async restoreEditorPane(id: string, signal: AbortSignal): Promise<void> {
		await this.sessionsReady;
		signal.throwIfAborted();
		this.syncSessions(id);
	}

	private restoreViewState(raw: string | undefined): { readonly sessionId: string; readonly threadId: string; } | undefined {
		if (!raw) return undefined;
		const restoreSelection = !this.sessionService.active && !this.sessionService.activeUntitledSession;
		try {
			const value: unknown = JSON.parse(raw);
			if (isRecord(value) && value.version === 2 && typeof value.sessionsSidebarWidth === 'number'
				&& Number.isFinite(value.sessionsSidebarWidth) && value.sessionsSidebarWidth >= SessionChatViewPane.SESSIONS_SIDEBAR_MIN_WIDTH) {
				this.sessionsSidebarWidth = value.sessionsSidebarWidth;
			}
			if (!restoreSelection) return undefined;
			if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.drafts)) {
				throw new TypeError(localize('chat.selection.invalid', 'Invalid stored Chat selection.'));
			}
			const drafts = value.drafts.map(value => {
				const draft = readUntitledSession(value);
				if (!draft) throw new TypeError(localize('chat.selection.invalid', 'Invalid stored Chat selection.'));
				return draft;
			});
			if (new Set(drafts.map(draft => draft.untitledSessionId)).size !== drafts.length) {
				throw new TypeError(localize('chat.selection.invalid', 'Invalid stored Chat selection.'));
			}
			const active = value.active;
			if (active !== undefined && (!isRecord(active) || (active.kind === 'untitled'
				? typeof active.id !== 'string' || !drafts.some(draft => draft.untitledSessionId === active.id)
				: active.kind !== 'session' || typeof active.sessionId !== 'string' || !active.sessionId || typeof active.threadId !== 'string' || !active.threadId))) {
				throw new TypeError(localize('chat.selection.invalid', 'Invalid stored Chat selection.'));
			}
			if (value.version === 2) {
				const opened = value.opened;
				if (!Array.isArray(opened) || !opened.every(id => typeof id === 'string' && /^(untitled|session):.+$/u.test(id))
					|| new Set(opened).size !== opened.length
					|| value.threads !== undefined && (!isRecord(value.threads) || !Object.entries(value.threads).every(([id, thread]) =>
						opened.includes(id) && id.startsWith('session:') && typeof thread === 'string' && thread.length > 0))) {
					throw new TypeError(localize('chat.selection.invalid', 'Invalid stored Chat selection.'));
				}
				this.openedPaneIds = [...opened];
				if (isRecord(value.groups)) {
					try {
						this.restoredGroups = parseEditorWorkingSet(value.groups as unknown as EditorWorkingSet, 0);
					} catch {
						// Invalid group geometry must not prevent recovery of the tabs and their drafts.
						this.restoredGroups = undefined;
					}
				}
				if (isRecord(value.threads)) {
					for (const [id, thread] of Object.entries(value.threads)) this.restoredThreadIds.set(id, thread as ThreadId);
				}
			}
			for (const draft of drafts) this.sessionService.restoreUntitledSession(draft);
			if (isRecord(value.active) && value.active.kind === 'untitled') this.sessionService.selectUntitledSession(value.active.id as string);
			if (isRecord(value.active) && value.active.kind === 'session') return { sessionId: value.active.sessionId as string, threadId: value.active.threadId as string };
		} catch (error) {
			if (!restoreSelection) return undefined;
			this.failedSelectionRevision = this.sessionService.navigationRevision;
			this.notifications.error(localize('chat.selection.restoreFailed', 'Could not restore the Chat selection: {0}', String(error)));
		}
		return undefined;
	}

	protected override saveViewState(): void {
		if (this.restoringViewState || this.failedSelectionRevision !== undefined || this.viewDisposed) return;
		const draft = this.sessionService.activeUntitledSession;
		const selected = this.sessionService.active;
		const active = draft ? { kind: 'untitled', id: draft.untitledSessionId }
			: selected ? { kind: 'session', sessionId: selected.session.sessionId, threadId: selected.threadId } : undefined;
		const threads = Object.fromEntries(this.openedPaneIds.flatMap(id => {
			const threadId = this.panes.get(id)?.threadId ?? this.restoredThreadIds.get(id);
			return threadId ? [[id, threadId]] : [];
		}));
		const opened = this.openedPaneIds.filter(id => {
			const pane = this.panes.get(id);
			return !pane || !this.embeddedChats.has(pane);
		});
		const groups = this.groupedEditors.value?.save();
		this.storage.store('chat.viewState', JSON.stringify({ version: 2, drafts: this.sessionService.untitledSessions, opened, threads, active, groups, sessionsSidebarWidth: this.sessionsSidebarWidth }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	override focusInput(): void {
		const popup = this.activePane && this.detachedPanes.get(this.activePane);
		if (popup) {
			void popup.mount.focus().catch(error => this.notifications.error(String(error)));
		} else {
			super.focusInput();
		}
	}

	async openInNewWindow(selection?: SessionsViewSelection): Promise<void> {
		if (!selection) {
			const draft = this.sessionService.activeUntitledSession;
			const active = this.sessionService.active;
			selection = draft ? { kind: 'untitled', session: draft } : active ? { kind: 'session', active } : undefined;
		}
		if (!selection) return;
		if (selection.kind === 'untitled') {
			const materialized = this.sessionService.getSessionReplacement(selection.session.untitledSessionId);
			const session = materialized && getSessionById(this.sessionService, materialized.sessionId);
			if (session && materialized) selection = { kind: 'session', active: { session, threadId: materialized.threadId } };
		}
		const paneId = selection.kind === 'untitled' ? untitledSessionPaneId(selection.session) : sessionPaneId(selection.active.session);
		// Open a catalog entry without navigating the IDE's foreground conversation.
		this.syncSessions(paneId);
		const pane = this.panes.get(paneId);
		if (!pane) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
		const releasingEditor = this.releaseSessionEditor(pane);
		if (releasingEditor && !await releasingEditor || this.viewDisposed || pane.isDisposed) return;
		await this.chatWindows.open(getSessionChatResource(pane.model.selectedSession));
	}

	private getChatWindowContent(pane: ChatWidget<ChatWidgetModel>): IChatWindowContent {
		const selection = pane.model.selectedSession;
		return {
			element: pane.element,
			title: selection.kind === 'session' ? selection.active.session.title.get() : selection.session.title,
			isAvailable: () => !this.viewDisposed && !pane.isDisposed && [...this.panes.values()].includes(pane),
			getResource: () => getSessionChatResource(pane.model.selectedSession),
			setVisible: visible => pane.setVisible(visible),
			focus: () => pane.focus(),
			mount: mount => this.mountDetachedPane(pane, mount),
		};
	}

	private mountDetachedPane(
		pane: ChatWidget<ChatWidgetModel>,
		mount: IChatWindowMount,
	): void {
		const { titleId, resources } = mount;
		const placeholder = h(this.paneHost.ownerDocument, 'div', { className: 'ash-chat-detached-chat' });
		placeholder.id = `${pane.element.id}-detached`;
		resources.add(new Button(placeholder, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.window.focus', 'Chat is open in another window'),
			onClick: () => { void mount.focus().catch(error => this.notifications.error(String(error))); },
		}));
		this.detachedPanes.set(pane, { mount, titleId, placeholder, get visible() { return !pane.element.hidden; } });
		resources.add(toDisposable(() => {
			this.detachedPanes.delete(pane);
			placeholder.remove();
			if (this.viewDisposed || ![...this.panes.values()].includes(pane)) return;
			// Reattach the retained editor before the popup document is destroyed.
			this.paneHost.append(pane.element);
			if (pane.sessionId && pane.threadId) this.sessionService.selectThread(pane.sessionId, pane.threadId);
			else if (pane.model.untitledSessionId) this.sessionService.selectUntitledSession(pane.model.untitledSessionId);
			this.syncSessions();
			if (!this.editorMount) void this.viewsService.openViewContainer(CHAT_VIEW_CONTAINER_ID).catch(onUnexpectedError);
			this.paneHost.ownerDocument.defaultView?.focus();
			pane.focus();
		}));
		this.syncSessions();
	}

	protected override get selectionRevision(): number {
		return this.sessionService.navigationRevision;
	}

	public override createEmbeddedChat(parent: HTMLElement, titleId: string, options: IChatWidgetViewOptions = {}): IQuickChatSession {
		let disposed = false;
		const draft = this.sessionService.createNewSession(undefined, undefined, undefined, false).composer!;
		this.embeddedOptions.set(draft.untitledSessionId, {
			get showWelcome() { return disposed ? undefined : options.showWelcome; },
			get agentPicker() { return disposed ? undefined : options.agentPicker; },
			defaultTaskCommand: options.defaultTaskCommand,
			get workspacePickerDelegate() { return disposed ? undefined : options.workspacePickerDelegate; },
			submitHandler: (query, contexts, signal, taskCommand) => disposed || !options.submitHandler ? Promise.resolve(false) : options.submitHandler(query, contexts, signal, taskCommand),
		});
		const id = untitledSessionPaneId(draft);
		// Build the widget before mounting it. An intermediate sidebar tab would open
		// another editor for Quick Chat or the Welcome page during grid restore.
		this.updateSessions(id);
		const pane = this.panes.get(id)!;
		this.embeddedOptions.delete(draft.untitledSessionId);
		const resources = new DisposableStore();
		const retired = resources.add(new Emitter<void>());
		setDisposableOwner(resources, this);
		const session: IQuickChatSession = {
			[Symbol.dispose]: () => session.dispose(),
			widget: pane,
			onDidDispose: retired.event,
			setVisible: visible => {
				const mount = this.embeddedChats.get(pane);
				if (mount?.session !== session) return;
				mount.visible = visible;
				pane.setVisible(visible);
			},
			reveal: () => {
				if (disposed) return;
				session.dispose();
				if (pane.sessionId && pane.threadId) this.sessionService.selectThread(pane.sessionId, pane.threadId);
				else if (pane.model.untitledSessionId) this.sessionService.selectUntitledSession(pane.model.untitledSessionId);
				this.syncSessions();
			},
			dispose: () => {
				if (disposed) return;
				disposed = true;
				this.embeddedChats.delete(pane);
				// Only reveal() promotes the borrowed widget to a Chat tab. In particular,
				// closing Welcome during shutdown must not add its draft to the active group.
				this.openedPaneIds = this.openedPaneIds.filter(id => this.panes.get(id) !== pane);
				pane.input.render(pane.model.inputState);
				this.paneHost.append(pane.element);
				retired.fire();
				resources.dispose();
				queueMicrotask(() => { if (!this.viewDisposed) this.syncSessions(); });
			},
		};
		this.embeddedChats.set(pane, { session, titleId, visible: true });
		parent.append(pane.element);
		this.syncSessions();
		this.saveViewState();
		return session;
	}

	private createChatPane(selection: ChatWidgetSelection, options?: IChatWidgetViewOptions): ChatWidget<ChatWidgetModel> {
		const providerId = selection.kind === 'untitled' ? selection.session.providerId : selection.active.session.providerId;
		const resources = new DisposableStore();
		const services = providerId && providerId !== LOCAL_AGENT_HOST_PROVIDER_ID
			? resources.add(this.providerScopes.createScope(undefined, providerId))
			: this.instantiationService;
		let model: ChatWidgetModel | undefined;
		let pane: ChatWidget<ChatWidgetModel> | undefined;
		try {
			model = services.createInstance(ChatWidgetModel, { selection, discoverAgentChoices: true });
			const conversation = model;
			const log = services.getOptional(ILogService);
			if (log) resources.add(logSessionHistoryBinding(log, model.onDidFinishHistoryBinding));
			const editor = this.editorService;
			const openTurnChanges: IChatWidgetViewOptions['openTurnChanges'] = editor && (async ({ sessionId, threadId, turnId }, signal) => {
				const input = await createTurnMultiDiffEditorInput(this.chatService, { session: { sessionId }, threadId }, { turnId }, undefined, signal);
				if (!signal.aborted) await editor.openEditor(input, { pinned: true });
			});
			pane = services.createInstance(ChatWidget<ChatWidgetModel>,
				this.paneHost,
				`ash-chat-pane-${++chatPaneInstanceId}`,
				model,
				() => { this.sessionService.createNewSession(); },
				this.contextMenuService,
				this.contextViewService,
				this.commandService,
				this.accessibleViewService,
				this.notifications,
				this.openerService,
				this.editorService,
				(resource: URI) => readMarkdownImageResource(this.fileService, resource),
				undefined, {
				...options, virtualizeHistoryFrom: options?.virtualizeHistoryFrom ?? chatHistoryVirtualizeFrom, configureModelInMenu: true, chatModelSlider: true, openTurnChanges,
				get showWelcome() { return options?.showWelcome; },
				get agentPicker() { return options?.agentPicker; },
				changes: {
					refreshConversation: () => conversation.refreshChanges(),
					readWorkspace: () => readWorkspaceChanges(this.commandService),
				},
			},
			);
			resources.add(this.hosts.registerHost(model.host, pane.element));
			resources.add(services.createInstance(SessionArtifacts, pane, model));
			this.paneScopes.set(pane, resources);
			return pane;
		} catch (error) {
			// Widget construction may fail before it can return an owner for the model.
			try {
				if (pane) pane.dispose();
				else model?.dispose();
			} finally {
				resources.dispose();
			}
			throw error;
		}
	}

	protected override syncSessions(openPaneId?: string): void {
		super.syncSessions(openPaneId);
		const pane = this.sidebarPane;
		this.selectedChatBinding.set(pane && !this.editorMount && !this.detachedPanes.has(pane) ? pane.model.host : undefined, undefined);
	}

	private createEditorGroups(restored?: EditorWorkingSet): AgentsChatPartEditors {
		const editors = this.instantiationService.createInstance(AgentsChatPartEditors, this.paneHost, {
			select: (id: string) => this.activatePane(id),
			closed: (tab, next, record) => this.didCloseChatTab(tab, next, record),
			actions: (id, order) => this.getTabActions(id, order),
			changed: () => this.saveGroups.schedule(),
			collapse: (order: readonly string[]) => {
				const focused = editors.part.domNode.contains(this.element.ownerDocument.activeElement);
				this.openedPaneIds = [...order, ...this.openedPaneIds.filter(id => !order.includes(id))];
				this.groupedEditors.clear();
				this.syncSessions();
				this.saveViewState();
				if (focused) this.focusChatTab();
			},
		}, restored);
		this.groupedEditors.value = editors;
		return editors;
	}

	protected override renderEditorGroups(entries: readonly IChatViewPaneEntry<ChatWidgetModel>[], active: IChatViewPaneEntry<ChatWidgetModel> | undefined): boolean {
		const editors = this.groupedEditors.value;
		if (!editors) return false;
		editors.update(entries, active);
		return true;
	}

	async splitChat(direction: GroupDirection, resource?: URI): Promise<void> {
		await this.sessionsReady;
		if (this.viewDisposed || this.editorMount) return;
		const requested = resource && this.findChatTab(resource);
		if (resource && !requested) return;
		if (!this.chatTabs.length) return;
		const group = requested && this.groupedEditors.value?.groupFor(requested);
		const create = !requested || (group?.inputs.length ?? this.chatTabs.length) === 1;
		if (create && group) this.chatEditorPart?.activateGroup(group.id);
		const previous = this.findChatTab();
		if (create) this.sessionService.createNewSession();
		const target = create ? this.findChatTab() : requested;
		if (!target) return;
		if (direction === GroupDirection.RIGHT && this.layoutService.isPartVisible('chat')) {
			const size = this.layoutService.getPartSize('chat');
			const width = 2 * this.getOptimalWidth();
			if (size.width < width) this.layoutService.setPartSize('chat', new Dimension(width, size.height));
		}
		const editors = this.groupedEditors.value ?? this.createEditorGroups();
		this.syncSessions();
		await editors.split(target, direction, previous);
		this.saveViewState();
	}

	get chatEditorPart() { return this.groupedEditors.value?.part; }

	override async closeChatTab(tab: IChatViewPaneEntry<ChatWidgetModel>, record = true): Promise<void> {
		const editors = this.groupedEditors.value;
		if (editors && this.localTabs(tab.pane).length > 1) await editors.close(tab, record);
		else await super.closeChatTab(tab, record);
	}

	get chatTabs(): readonly IChatViewPaneEntry<ChatWidgetModel>[] {
		return this.editorMount ? [] : this.localTabs();
	}

	findChatTab(resource?: URI): IChatViewPaneEntry<ChatWidgetModel> | undefined {
		// Session headers use the Chat resource. Tab transfers use the window resource.
		return this.chatTabs.find(({ pane }) => resource
			? extUri.isEqual(pane.model.host.chatResource.get(), resource) || extUri.isEqual(getSessionChatResource(pane.model.selectedSession), resource)
			: pane === this.sidebarPane);
	}

	focusChatTab(): void {
		this.findChatTab()?.pane.focus();
	}

	protected override updateSessions(openPaneId?: string): {
		readonly entries: readonly IChatViewPaneEntry<ChatWidgetModel>[];
		readonly activePaneId: string | undefined;
	} {
		this.rekeyMaterializedPanes();
		const activePaneId = this.activePaneId();
		for (const id of [activePaneId, openPaneId]) {
			if (id && !this.openedPaneIds.includes(id)) this.openedPaneIds.push(id);
		}
		const entries: IChatViewPaneEntry<ChatWidgetModel>[] = [];
		const retainedPaneIds = new Set<string>();
		for (const untitledSession of this.sessionService.untitledSessions) {
			const paneId = untitledSessionPaneId(untitledSession);
			if (!this.openedPaneIds.includes(paneId)) continue;
			retainedPaneIds.add(paneId);
			let pane = this.panes.get(paneId);
			if (!pane) {
				pane = this.createChatPane({ kind: 'untitled', session: untitledSession }, this.embeddedOptions.get(untitledSession.untitledSessionId));
				pane.bindDraftStorage({
					read: identity => readNewChatDraftState(this.storage, identity),
					write: (identity, draft) => writeNewChatDraftState(this.storage, draft, identity),
					flush: () => this.storage.flush(),
				}, this.lifecycleService.onWillShutdown);
				setDisposableOwner(pane, this);
				this.panes.set(paneId, pane);
			} else {
				pane.model.selectUntitledSession(untitledSession);
			}
			entries.push({
				id: paneId, label: untitledSession.title.trim() || localize('chat.title.new', 'New Chat'), pane,
				getActions: () => this.getSessionTabActions({ kind: 'untitled', session: untitledSession }),
			});
		}
		for (const session of this.sessionService.sessions) {
			if (session.isArchived.get() !== false) continue;
			const selection = this.selectionForSession(session);
			if (!selection) continue;
			const paneId = sessionPaneId(session);
			if (!this.openedPaneIds.includes(paneId)) continue;
			retainedPaneIds.add(paneId);
			let pane = this.panes.get(paneId);
			// Catalog history is not an opened conversation. Instantiating every
			// entry also restores every subscription and catalog read on reconnect.
			if (!pane) {
				pane = this.createChatPane({ kind: 'session', active: selection });
				pane.bindDraftStorage({
					read: identity => readNewChatDraftState(this.storage, identity),
					write: (identity, draft) => writeNewChatDraftState(this.storage, draft, identity),
					flush: () => this.storage.flush(),
				}, this.lifecycleService.onWillShutdown);
				setDisposableOwner(pane, this);
				this.panes.set(paneId, pane);
			} else {
				void pane.model.selectThread(selection);
			}
			const selectedThread = session.getChat(selection.threadId);
			const threadTitle = selectedThread !== session.mainChat.get() ? selectedThread?.title.get() : undefined;
			entries.push({
				id: paneId, label: threadTitle?.trim() || session.title.get().trim() || localize('chat.title.default', 'Chat'), pane,
				getActions: () => this.getSessionTabActions({ kind: 'session', active: selection }),
			});
		}
		for (const [paneId, pane] of this.panes) {
			if (retainedPaneIds.has(paneId)) continue;
			this.panes.delete(paneId);
			this.embeddedChats.get(pane)?.session.dispose();
			this.detachedPanes.get(pane)?.mount.close();
			pane.dispose();
			this.paneScopes.deleteAndDispose(pane);
		}
		if (!this.restoringViewState) this.openedPaneIds = this.openedPaneIds.filter(id => retainedPaneIds.has(id));
		return {
			activePaneId,
			entries: entries.map(entry => {
				const embedded = this.embeddedChats.get(entry.pane);
				if (embedded) {
					return { ...entry, embedded: { titleId: embedded.titleId, visible: embedded.visible } };
				}
				const popup = this.detachedPanes.get(entry.pane);
				if (!popup) {
					return entry;
				}
				popup.mount.setTitle(entry.label);
				return { ...entry, detached: popup };
			}),
		};
	}

	private getSessionTabActions(selection: SessionsViewSelection): readonly IAction[] {
		const actions = createSessionItemActions(selection, this.commandService, this.listModel, this.notifications, {
			openInNewWindow: () => this.openInNewWindow(selection),
		})
			.filter(action => ['agentSession.rename', 'sessions.list.togglePin', 'sessions.openInNewWindow'].includes(action.id));
		const rename = actions.find(action => action.id === 'agentSession.rename')!;
		return [
			rename,
			{
				id: ForkConversationActionId, label: localize('sessions.history.fork', 'Fork'), tooltip: '', enabled: selection.kind === 'session',
				run: () => {
					if (selection.kind !== 'session') return;
					return this.commandService.executeCommand(ForkConversationActionId, {
						sessionId: selection.active.session.sessionId, threadId: selection.active.threadId,
					}).catch(error => this.notifications.error(String(error)));
				},
			},
			...actions.filter(action => action !== rename),
			{
				id: SPLIT_CHAT_RIGHT, label: localize('workbench.splitEditorRight', 'Split Right'),
				enabled: !this.editorMount, tooltip: '', run: () => this.splitChat(GroupDirection.RIGHT, getSessionChatResource(selection)),
			},
			{
				id: SPLIT_CHAT_DOWN, label: localize('workbench.splitEditorDown', 'Split Down'),
				enabled: !this.editorMount, tooltip: '', run: () => this.splitChat(GroupDirection.DOWN, getSessionChatResource(selection)),
			},
			...(selection.kind === 'session'
				? createSessionWorkspaceActions(selection.active.session.sessionId, selection.active.threadId, this.sessionService, this.commandService)
				: []),
		];
	}

	private selectionForSession(session: ISession): IActiveSessionThread | undefined {
		const pane = this.panes.get(sessionPaneId(session));
		const retainedThreadId = pane?.threadId ?? this.restoredThreadIds.get(sessionPaneId(session));
		const active = this.sessionService.activeUntitledSession ? undefined : this.sessionService.active;
		const canOpen = (chat: IChat) => chat.isArchived.get() === false;
		if (pane && this.detachedPanes.has(pane) && retainedThreadId && session.chats.get().some(chat => chat.threadId === retainedThreadId && canOpen(chat))) {
			return { session, threadId: retainedThreadId };
		}
		if (
			active?.session.sessionId === session.sessionId &&
			session.chats.get().some(chat => chat.threadId === active.threadId && canOpen(chat))
		) {
			return { session, threadId: active.threadId };
		}
		if (retainedThreadId && session.chats.get().some(chat => chat.threadId === retainedThreadId && canOpen(chat))) {
			return { session, threadId: retainedThreadId };
		}
		const chats = session.chats.get().filter(canOpen);
		const thread = getMainChat(session, chats) ?? chats[0];
		return thread ? { session, threadId: thread.threadId } : undefined;
	}

	protected override ensureConversationForVisibleChat(): void {
		if (!this.isBodyVisible() || [...this.panes.values()].some(pane => !this.embeddedChats.has(pane))) return;
		const session = this.sessionService.createNewSession();
		if (this.sessionService.state === 'loading' && this.initialUntitledSessionId === undefined) {
			this.initialUntitledSessionId = session.sessionId;
		}
	}

	private discardInitialUntitledSessionWhenDurableChatExists(): void {
		const untitledSessionId = this.initialUntitledSessionId;
		this.initialUntitledSessionId = undefined;
		if (!untitledSessionId || !this.panes.has(`untitled:${untitledSessionId}`)) return;
		if (this.sessionService.sessions.some(session => session.isArchived.get() === false && this.selectionForSession(session))) {
			this.sessionService.discardUntitledSession(untitledSessionId);
		}
	}

	private activePaneId(): string | undefined {
		const untitledSession = this.sessionService.activeUntitledSession;
		if (untitledSession) return untitledSessionPaneId(untitledSession);
		const active = this.sessionService.active;
		return active ? sessionPaneId(active.session) : undefined;
	}

	private rekeyMaterializedPanes(): void {
		for (const [paneId, pane] of [...this.panes]) {
			const draftId = pane.model.untitledSessionId;
			const sessionId = pane.sessionId ?? (draftId ? this.sessionService.getSessionReplacement(draftId)?.sessionId : undefined);
			if (!sessionId) continue;
			const materializedPaneId = sessionPaneIdFromId(sessionId);
			if (paneId === materializedPaneId) continue;
			this.openedPaneIds = [...new Set(this.openedPaneIds.map(id => id === paneId ? materializedPaneId : id))];
			const existing = this.panes.get(materializedPaneId);
			if (existing && existing !== pane) {
				const origin = pane.model.materializingUntitledSessionId;
				const active = this.sessionService.active;
				// Keep the first submission's editor and lifetime when the catalog arrived
				// before its create response. A deliberately selected durable draft wins.
				if (origin && paneId === `untitled:${origin}` && pane === this.activePane && active?.session.sessionId === sessionId && active.threadId === pane.threadId) {
					this.panes.delete(materializedPaneId);
					this.detachedPanes.get(existing)?.mount.close();
					existing.dispose();
					this.paneScopes.deleteAndDispose(existing);
				} else {
					this.panes.delete(paneId);
					this.embeddedChats.get(pane)?.session.dispose();
					this.detachedPanes.get(pane)?.mount.close();
					pane.dispose();
					this.paneScopes.deleteAndDispose(pane);
					continue;
				}
			}
			this.panes.delete(paneId);
			this.panes.set(materializedPaneId, pane);
		}
	}

	protected override activatePane(id: string, threadId?: string): void {
		const pane = this.panes.get(id);
		if (!pane) return;
		if (pane.model.untitledSessionId) this.sessionService.selectUntitledSession(pane.model.untitledSessionId);
		else if (pane.sessionId && pane.threadId) {
			const session = threadId && getSessionById(this.sessionService, pane.sessionId);
			this.sessionService.selectThread(pane.sessionId, session && isActiveThread(session, threadId) ? threadId : pane.threadId);
		}
	}



}

/** Validates the optional Git extension's command result at its process boundary. */
async function readWorkspaceChanges(commands: ICommandService): Promise<ChatChangesStatistics | undefined> {
	let result: unknown;
	try {
		result = await commands.executeCommand('git.getChangesSummary');
	} catch (error) {
		if (error instanceof Error && error.message === 'Unknown command: git.getChangesSummary') return undefined;
		throw error;
	}
	if (!result || typeof result !== 'object') throw new TypeError('Invalid workspace changes summary');
	const value = result as Record<string, unknown>;
	for (const key of ['files', 'additions', 'deletions']) {
		if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || value[key] < 0) throw new TypeError('Invalid workspace change statistics');
	}
	if (value.partial !== undefined && typeof value.partial !== 'boolean') throw new TypeError('Invalid workspace change coverage');
	return { files: value.files as number, additions: value.additions as number, deletions: value.deletions as number, partial: value.partial === true };
}

function isActiveThread(session: ISession, threadId: ThreadId): boolean {
	return session.chats.get().some((thread) => thread.threadId === threadId && thread.isArchived.get() === false);
}

function untitledSessionPaneId(session: ISessionComposerState): string {
	return `untitled:${session.untitledSessionId}`;
}

function sessionPaneId(session: ISession): string {
	return sessionPaneIdFromId(session.sessionId);
}

function sessionPaneIdFromId(sessionId: string): string {
	return `session:${sessionId}`;
}

async function readMarkdownImageResource(fileService: IFileService, resource: URI): Promise<Blob> {
	const file = resolveMarkdownWorkspaceResource(resource);
	if (!file) throw new Error('Unsupported Markdown image resource');
	const extension = /\.([A-Za-z]+)$/u.exec(file.path)?.[1]?.toLowerCase();
	let mime: string | undefined;
	switch (extension) {
		case 'png': mime = 'image/png'; break;
		case 'jpg':
		case 'jpeg': mime = 'image/jpeg'; break;
		case 'gif': mime = 'image/gif'; break;
		case 'webp': mime = 'image/webp'; break;
	}
	if (!mime) throw new Error('Unsupported Markdown image type');
	const { bytes } = await fileService.readFileBytes(file);
	return new Blob([new Uint8Array(bytes)], { type: mime });
}

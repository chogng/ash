import { getActiveSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IsNewChatSessionContext } from '../../common/contextkeys.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { registerSessionSwipeNavigation } from './sessionSwipeNavigation.js';
import { MenusRegistry, MenuId } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey, type IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Menus } from '../menus.js';
import { localize2 } from '../../../../../nls.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import type { ChatContextAttachment, ChatDraftMedia } from '../../../../services/chat/common/chatContextService.js';
import './media/sessionsGridContent.css';
import { addDisposableListener, Dimension, getWindow, h, type IDimension } from '../../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../../base/browser/observer.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import type { ISession } from '../../../../services/sessions/common/session.js';
import type { ISessionGridPane } from '../../../../services/sessions/browser/sessionGridPane.js';
import type { ISessionView } from '../../../../services/sessions/browser/sessionsPartService.js';
import { ChatVersionPane, ISessionsService } from '../sessionsService.js';
import type { ISessionsPartContent, ISessionsPartContentHost } from '../../../../browser/parts/sessions/sessionsPartContent.js';
import { type SessionsViewSelection, sessionViewSelectionKey } from '../../../../services/sessions/browser/visibleSessions.js';
import { IChatWindowService, type IChatWindowContent, type IChatWindowMount } from '../../../chatWindow/browser/chatWindow.js';
import { getSessionChatResource } from '../sessionsChatWindowProvider.js';
import { ISessionPaneFactory, SessionView, type ISessionPane, type ISessionsConversationPane } from './sessionView.js';
import { SessionGridLayout } from '../../../../browser/parts/sessions/sessionGridLayout.js';
import { bindSessionGridLayoutStorage, loadSessionGridLayout } from '../../../../browser/parts/sessions/sessionGridState.js';
import { Direction, type IView } from '../../../../../base/browser/ui/grid/grid.js';
import { combinedDisposable, Disposable, DisposableMap, type IDisposable, setDisposableOwner, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { WELCOME_COMPLETE_KEY } from '../../../../services/sessions/common/welcome.js';
import { getMainChat, getSessionWindowMode, type SessionId } from '../../../../services/sessions/common/session.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { IOpenAgentsWindowOptions } from '../../../../../platform/native/common/nativeHost.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ChatContentWidthController } from './chatContentWidth.js';
import type {
	ISessionsConversationService,
	SessionsConversationKind,
} from '../../../../services/sessions/common/sessionsConversation.js';

function chatPaneKey(pane: ISessionGridPane): string {
	return pane instanceof ChatVersionPane ? pane.id : pane.chatSource!;
}

/** Composition and navigation supplied by the window hosting this grid. */
export interface ISessionsGridDelegate {
	readonly _serviceBrand: undefined;
	readonly createChatPane: (
		container: HTMLElement,
		panelId: string,
		selection: SessionsViewSelection,
	) => ISessionsConversationPane;
	readonly returnToGrid: (selection: SessionsViewSelection) => void;
	readonly singlePane?: boolean;
	readonly createComparisonControls?: (container: HTMLElement) => IDisposable;
	readonly createSessionActivityBar?: (container: HTMLElement) => IDisposable;
}

export const ISessionsGridDelegate = createServiceIdentifier<ISessionsGridDelegate>('sessionsGridDelegate');

export type AgentSessionView = SessionView<SessionsViewSelection, ISessionsConversationPane>;

const sessionInfoAvailable = new RawContextKey<boolean>('sessions.infoAvailable', false);
const sessionInfoVisible = new RawContextKey<boolean>('sessions.infoVisible', false);

/** Hosts the shared session grid and its visible SessionViews. */
export class SessionsGridContent extends Disposable implements ISessionsPartContent, ISessionsConversationService {
	declare readonly _serviceBrand: undefined;
	static readonly ID = 'workbench.sessions.grid';
	private content!: HTMLElement;
	private readonly chatViews = this._register(new DisposableMap<string, SessionView<string, ISessionPane>>());
	private desktopPanes: readonly ISessionGridPane[] = [];
	private readonly renderedSource = observableValue<ISessionGridPane | undefined>(this, undefined);
	readonly hasDesktopChatSource = this.renderedSource.map(pane => pane !== undefined);
	private get desktopChatView(): SessionView<string, ISessionPane> | undefined {
		const pane = this.renderedSource.get();
		return pane && this.chatViews.get(chatPaneKey(pane));
	}
	private grid!: SessionGridLayout;
	private empty!: SessionsChatEmptyView;
	private readonly entries = new Map<string, AgentSessionView>();
	// Keep only the last two displaced, materialized conversations. Their hidden lists
	// retain rendered rows and reading position until remounted or evicted.
	private readonly recentViews = new Map<string, AgentSessionView>();
	private lastHostSize: IDimension | undefined;
	private activeAgentView: AgentSessionView | undefined;
	private readonly splitActive: IContextKey<boolean>;
	private readonly infoAvailable: IContextKey<boolean>;
	private readonly infoVisible: IContextKey<boolean>;
	private readonly focusPaneEmitter = this._register(new Emitter<string>());
	readonly onDidFocusPane = this.focusPaneEmitter.event;
	private readonly maximizeSession = this._register(new Emitter<{ session: ISession; maximized: boolean; }>());
	readonly onDidToggleMaximizeSession = this.maximizeSession.event;
	private readonly mountedPanes = new Map<string, ISessionGridPane>();
	private kind: SessionsConversationKind = 'code';
	private visible = true;
	private get agentViewsVisible(): boolean { return this.visible && !this.desktopChatView; }
	private switching = Promise.resolve();
	private readonly detachedViews = new WeakMap<AgentSessionView, { readonly placeholder: IView; readonly mount: IChatWindowMount; closeRequested?: boolean; }>();
	private readonly chatContentWidth: ChatContentWidthController;

	isDraftMounted(draftId: string): boolean { return this.entries.has(`untitled:${draftId}`); }

	constructor(
		private readonly host: ISessionsPartContentHost,
		@ISessionsGridDelegate private readonly delegate: ISessionsGridDelegate,
		@ISessionsService private readonly sessions: ISessionsService,
		@IInstantiationService services: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@IChatWindowService private readonly chatWindows: IChatWindowService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ISessionsManagementService private readonly sessionService: ISessionsManagementService,
		@INotificationService private readonly notifications: INotificationService,
		@ISessionPaneFactory private readonly chatViewsFactory: ISessionPaneFactory,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		this._register(chatViewsFactory.onDidUnregisterSource(id => {
			if (this.renderedSource.get()?.chatSource === id) sessions.setChatSource(undefined);
			for (const [key, view] of this.chatViews) {
				if (view.currentSelection === id) this.chatViews.deleteAndDispose(key);
			}
		}));
		this.chatContentWidth = this._register(services.createInstance(ChatContentWidthController));
		this.infoAvailable = sessionInfoAvailable.bindTo(contextKeys);
		this.infoVisible = sessionInfoVisible.bindTo(contextKeys);
		this._register(toDisposable(() => contextKeys.bufferChangeEvents(() => {
			this.infoAvailable.reset();
			this.infoVisible.reset();
		})));
		this._register(
			CommandsRegistry.register('ash.sessions.toggleInfo', () => this.activeInfoPane?.toggleInfo?.()),
		);
		const infoCommand = {
			id: 'ash.sessions.toggleInfo',
			title: localize2({ bundle: 'ash', key: 'sessions.info.toggle' }, 'Toggle session information'),
			icon: Lxicon.railSession,
			toggled: sessionInfoVisible.isEqualTo(true),
		};
		this._register(MenusRegistry.appendMenuItems([
			{
				id: Menus.SessionTitleBar,
				item: {
					command: infoCommand,
					when: ContextKeyExpr.and(sessionInfoAvailable.isEqualTo(true), ContextKeyExpr.not(IsNewChatSessionContext.key)),
					group: 'navigation',
					order: -1,
				},
			},
			{ id: MenuId.CommandPalette, item: { command: infoCommand, when: sessionInfoAvailable.isEqualTo(true) } },
		]));
		this.splitActive = new RawContextKey('sessions.splitActive', false).bindTo(contextKeys);
		this._register(toDisposable(() => this.splitActive.reset()));
		const splitCommands = [
			{ id: 'sessions.focusLeft', title: localize2('sessions.focusLeft', 'Focus Session to the Left'), run: () => this.focusNeighbor(Direction.Left) },
			{ id: 'sessions.focusRight', title: localize2('sessions.focusRight', 'Focus Session to the Right'), run: () => this.focusNeighbor(Direction.Right) },
			{ id: 'sessions.focusAbove', title: localize2('sessions.focusAbove', 'Focus Session Above'), run: () => this.focusNeighbor(Direction.Up) },
			{ id: 'sessions.focusBelow', title: localize2('sessions.focusBelow', 'Focus Session Below'), run: () => this.focusNeighbor(Direction.Down) },
			{
				id: 'sessions.toggleMaximized', title: localize2('sessions.toggleMaximized', 'Toggle Maximized Session'), run: () => {
					const pane = this.activeGridPane;
					if (pane) this.toggleMaximizePane(pane);
				}
			},
		];
		for (const { id, title, run } of splitCommands) {
			this._register(CommandsRegistry.register(id, () => { if (this.splitActive.get()) run(); }));
			this._register(MenusRegistry.appendMenuItem(MenuId.CommandPalette, {
				command: { id, title },
				when: ContextKeyExpr.has('sessions.splitActive'),
			}));
		}
	}

	render(contentArea: HTMLElement): void {
		const { storageService, sessionService, delegate } = this;
		this.content = h(contentArea.ownerDocument, 'section');
		this.content.className = 'ash-sessions-chat-view';
		this._register(this.trackViewed(this.content.ownerDocument, () => this.markActiveViewViewed()));
		if (!delegate.singlePane) this._register(registerSessionSwipeNavigation(this.content, this.configuration, this.commands));
		contentArea.append(this.content);
		this.empty = this._register(
			new SessionsChatEmptyView(this.content, () =>
				storageService.getBoolean(WELCOME_COMPLETE_KEY, StorageScope.PROFILE, false),
			),
		);
		this.grid = this._register(new SessionGridLayout(this.content, this.empty, delegate.singlePane ? undefined : loadSessionGridLayout(storageService)));
		if (!delegate.singlePane) this._register(bindSessionGridLayoutStorage(storageService, this.grid, this.lifecycle));
		if (!delegate.singlePane && delegate.createComparisonControls) {
			this._register(delegate.createComparisonControls(contentArea));
			this._register(autorun(reader => {
				contentArea.classList.toggle('desktop-chat-source', this.hasDesktopChatSource.read(reader));
				this.host.requestLayout();
			}));
		}
		if (!delegate.singlePane && delegate.createSessionActivityBar) {
			this._register(delegate.createSessionActivityBar(this.content));
		}
		this._register(observeElementSize(this.grid.element, ({ width, height }) => {
			if (width && height) this.grid.layout(width, height);
		}));
		this._register(
			storageService.onDidChangeValue(event => {
				if (event.scope === StorageScope.PROFILE && event.key === WELCOME_COMPLETE_KEY)
					this.empty.update(sessionService.state, sessionService.error);
			}),
		);
		this._register(
			toDisposable(() => {
				for (const view of this.entries.values()) {
					this.detachedViews.get(view)?.mount.close();
					view.dispose();
				}
				this.entries.clear();
				this.mountedPanes.clear();
				for (const view of this.recentViews.values()) view.dispose();
				this.recentViews.clear();
			}),
		);
		this.empty.update(sessionService.state, sessionService.error);
	}

	adjustChatContentWidth(windowContainer: HTMLElement): void {
		const host = (this.desktopChatView ?? this.activeAgentView)?.activeChat.element;
		// Center the preview on the conversation, excluding a docked session information rail.
		const column = host?.querySelector<HTMLElement>(':scope > .ash-chat-content-layout');
		const visible = column && this.content.contains(column) && column.clientWidth > 0;
		this.chatContentWidth.show(windowContainer, visible ? column : undefined, () => this.focus());
	}

	prepareChatSource(pane: ISessionGridPane): void {
		const key = chatPaneKey(pane);
		if (this.chatViews.has(key)) return;
		const version = pane instanceof ChatVersionPane ? pane : undefined;
		const view = new SessionView(this.content, {
			selection: pane.chatSource!,
			kind: 'chat',
			contentWidth: this.chatContentWidth,
			createPane: (_kind, container, _panelId, source) => this.chatViewsFactory.createChatView(source, container, version),
			activateSelection: () => this.focusPaneEmitter.fire(pane.id),
			closeSelection: version && (() => this.sessions.closeChatPane(version)),
		});
		this.chatViews.set(key, view);
	}

	private renderSource(pane: ISessionGridPane | undefined, panes: readonly ISessionGridPane[] = []): void {
		if (pane === this.renderedSource.get() && (!pane || panes === this.desktopPanes)) return;
		for (const next of panes) this.prepareChatSource(next);
		for (const old of this.desktopPanes) {
			if (!panes.includes(old)) this.chatViews.get(chatPaneKey(old))?.setVisible(false);
		}
		this.desktopPanes = panes;
		this.renderedSource.set(pane, undefined);
		if (pane) {
			this.reconcileGrid();
			this.updateContentVisibility();
			// Retain hidden sources across mode changes, but release closed version composers.
			for (const [key, view] of this.chatViews) {
				if (view.currentSelection === pane.chatSource && !panes.some(item => chatPaneKey(item) === key)) this.chatViews.deleteAndDispose(key);
			}
		}
	}

	setConversationKind(kind: SessionsConversationKind): Promise<void> {
		const switchKind = async () => {
			if (this.isDisposed) return;
			this.kind = kind;
			for (const view of this.entries.values()) {
				if (!this.detachedViews.has(view)) view.setConversationKind(kind);
			}
			this.updateInfoContext();
		};
		// Entry commands may overlap while a composer flushes its pending edits.
		this.switching = this.switching.then(switchKind, switchKind);
		return this.switching;
	}

	async didActiveCodeHistoryFail(): Promise<boolean> {
		const pane = this.activeAgentView?.activeChat;
		if (!pane?.didHistoryFail) return false;
		const failed = await pane.didHistoryFail();
		return failed && this.activeAgentView?.activeChat === pane;
	}

	focus(): void {
		const active = this.getActiveSessionView();
		const popup = active === this.activeAgentView && active ? this.detachedViews.get(active)?.mount : undefined;
		if (popup) {
			void popup.focus().catch(error => this.notifications.error(String(error)));
		} else if (active === this.activeAgentView || this.visible) {
			active?.focus();
		}
	}

	async openInNewWindow(selection: SessionsViewSelection): Promise<void> {
		await this.switching;
		if (this.isDisposed) return;
		await this.chatWindows.open(getSessionChatResource(selection));
	}

	get chatWindowViews(): ReadonlyMap<string, AgentSessionView> { return this.entries; }

	/** The main slot is keyed by session. Another thread needs its own retained view. */
	getChatWindowView(selection: SessionsViewSelection): AgentSessionView {
		if (selection.kind === 'session' && !selection.sideThread) {
			const side = { ...selection, sideThread: true } as const;
			const current = this.entries.get(sessionViewSelectionKey(selection))?.currentSelection;
			if (current?.kind === 'session' && current.active.threadId !== selection.active.threadId) {
				return this.getOrCreateView(side);
			}
			if (!current && this.entries.has(sessionViewSelectionKey(side))) return this.getOrCreateView(side);
		}
		return this.getOrCreateView(selection);
	}

	private releaseWindowView(view: AgentSessionView): void {
		const key = sessionViewSelectionKey(view.currentSelection);
		if (this.detachedViews.has(view) || this.mountedPanes.has(key) || this.entries.get(key) !== view) return;
		this.entries.delete(key);
		view.dispose();
	}

	getChatWindowContent(view: AgentSessionView): IChatWindowContent {
		const selection = view.currentSelection;
		return {
			element: view.element,
			title: selection.kind === 'session' ? selection.active.session.title.get() : selection.session.title,
			isAvailable: () => !this.isDisposed && !view.isDisposed,
			getResource: () => getSessionChatResource(view.currentSelection),
			release: () => this.releaseWindowView(view),
			didReturn: () => {
				if (view.currentSelection.kind === 'untitled' || this.canRetainView(view)) this.delegate.returnToGrid(view.currentSelection);
			},
			setVisible: visible => { if (!view.isDisposed) view.setVisible(visible); },
			layout: ({ width, height }) => view.layout(width, height),
			focus: window => {
				view.focus();
				this.markDetachedViewViewed(view, window.window.document);
			},
			mount: mount => this.mountDetachedView(view, mount),
		};
	}

	private mountDetachedView(
		view: AgentSessionView,
		mount: IChatWindowMount,
	): void {
		const { window, resources } = mount;
		const placeholder = h(this.content.ownerDocument, 'div', { className: 'ash-chat-detached-chat' });
		resources.add(new Button(placeholder, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.window.focus', 'Chat is open in another window'),
			onClick: () => {
				void mount.focus().catch(error => this.notifications.error(String(error)));
			},
		}));
		this.detachedViews.set(view, {
			mount,
			placeholder: {
				element: placeholder,
				onDidChange: Event.None,
				minimumWidth: view.minimumWidth,
				maximumWidth: view.maximumWidth,
				minimumHeight: view.minimumHeight,
				maximumHeight: view.maximumHeight,
				layout() { },
			},
		});
		resources.add(toDisposable(() => {
			this.detachedViews.delete(view);
			this.releaseWindowView(view);
			// Return the same pane before the popup document and its listeners go away.
			if (this.isDisposed || view.isDisposed || ![...this.entries.values()].includes(view)) return;
			this.reconcileGrid();
			view.setVisible(this.isAgentViewVisible(view));
			try { view.setConversationKind(this.kind); }
			catch (error) { this.notifications.error(String(error)); }
			if (this.agentViewsVisible && this.activeAgentView === view) view.focus();
		}));
		view.setSplit(false);
		this.reconcileGrid();
		const document = window.window.document;
		resources.add(this.trackViewed(document, () => this.markDetachedViewViewed(view, document)));
	}

	private markDetachedViewViewed(view: AgentSessionView, document: Document): void {
		if (this.detachedViews.get(view)?.mount.isActive()) this.markViewed(view.currentSelection, document);
	}

	private trackViewed(document: Document, markViewed: () => void): IDisposable {
		return combinedDisposable(
			addDisposableListener(getWindow(document), 'focus', markViewed),
			addDisposableListener(document, 'visibilitychange', markViewed),
			this.sessionService.onDidChange(markViewed),
		);
	}

	private markActiveViewViewed(): void {
		if (this.visible) this.markViewed(this.activeGridPane?.selection.get(), this.content.ownerDocument);
	}

	private markViewed(selection: SessionsViewSelection | undefined, document: Document): void {
		if (document.hidden || !document.hasFocus()) return;
		if (selection?.kind === 'session') {
			const { session, threadId } = selection.active;
			this.sessions.markVisibleThreadViewed({ sessionId: session.sessionId, threadId });
		}
	}

	private get activeGridPane(): ISessionGridPane | undefined {
		if (this.desktopChatView) return this.renderedSource.get();
		const view = this.activeAgentView;
		if (!view || this.detachedViews.has(view)) return undefined;
		return this.mountedPanes.get(sessionViewSelectionKey(view.currentSelection));
	}

	private keyOfPane(pane: ISessionGridPane): string | undefined {
		if (this.desktopPanes.includes(pane)) return chatPaneKey(pane);
		const selection = pane.selection.get();
		if (!selection || this.desktopChatView) return undefined;
		const key = sessionViewSelectionKey(selection);
		return this.mountedPanes.get(key) === pane ? key : undefined;
	}

	getViewOfPane(pane: ISessionGridPane): ISessionView | undefined {
		if (this.desktopPanes.includes(pane)) return this.chatViews.get(chatPaneKey(pane));
		const key = this.keyOfPane(pane);
		return key === undefined ? undefined : this.entries.get(key);
	}

	getActiveSessionView(): AgentSessionView | SessionView<string, ISessionPane> | undefined {
		return this.desktopChatView ?? this.activeAgentView;
	}

	getFocusedSessionView(): ISessionView | undefined {
		const focused = this.content.ownerDocument.activeElement;
		if (!focused || !this.content.contains(focused)) return undefined;
		if (this.desktopChatView) return [...this.chatViews].find(([, view]) => view.element.contains(focused))?.[1];
		return [...this.entries.values()].find(view => view.element.contains(focused));
	}

	getNeighborPane(pane: ISessionGridPane, direction: Direction): ISessionGridPane | undefined {
		const key = this.keyOfPane(pane);
		const neighbor = key && this.grid.neighbor(key, direction);
		if (this.desktopChatView) return this.desktopPanes.find(item => chatPaneKey(item) === neighbor);
		if (!neighbor || this.detachedViews.has(this.entries.get(neighbor)!)) return undefined;
		return this.mountedPanes.get(neighbor);
	}

	focusPane(pane: ISessionGridPane): void {
		if (this.desktopPanes.includes(pane)) {
			if (this.visible) {
				if (pane !== this.renderedSource.get()) this.focusPaneEmitter.fire(pane.id);
				this.chatViews.get(chatPaneKey(pane))?.focus();
			}
			return;
		}
		const key = this.keyOfPane(pane);
		const view = key && this.entries.get(key);
		if (!view || !this.visible || this.detachedViews.has(view)) return;
		if (view !== this.activeAgentView) this.focusPaneEmitter.fire(pane.id);
		view.focus();
	}

	toggleMaximizePane(pane: ISessionGridPane): void {
		const key = this.keyOfPane(pane);
		if (!key || this.detachedViews.has(this.entries.get(key)!)) return;
		const session = pane.session.get();
		const maximized = this.grid.toggleMaximized(key);
		if (session && maximized !== undefined) this.maximizeSession.fire({ session, maximized });
	}

	private focusNeighbor(direction: Direction): void {
		const active = this.activeGridPane;
		const neighbor = active && this.getNeighborPane(active, direction);
		if (neighbor) this.focusPane(neighbor);
	}

	private reconcileGrid(): void {
		const desktopChat = this.desktopChatView;
		const source = this.renderedSource.get();
		const candidates = desktopChat ? this.desktopPanes.map((pane, index) => {
			const id = chatPaneKey(pane);
			const view = this.chatViews.get(id)!;
			view.element.classList.toggle('last-slot', index === this.desktopPanes.length - 1);
			return { id, view };
		}) : [...this.mountedPanes.keys()].flatMap(id => {
			const view = this.entries.get(id);
			return view ? [{ id, view: this.detachedViews.get(view)?.placeholder ?? view }] : [];
		});
		const active = source ? chatPaneKey(source) : [...this.entries].find(([, view]) => view === this.activeAgentView)?.[0] ?? 'empty';
		// Project only the current pane. Keep sibling views and drafts in the model.
		const entries = this.delegate.singlePane ? candidates.filter(entry => entry.id === active) : candidates;
		const docked = entries.flatMap(({ view }) => view instanceof SessionView ? [view] : []);
		for (const view of docked) view.setSplit(docked.length > 1);
		this.splitActive.set(this.visible && entries.length > 1 && this.activeGridPane !== undefined);
		this.content.classList.toggle('single-chat', entries.length === 1);
		this.grid.reconcile(entries.length ? entries : [{ id: 'empty', view: this.empty }], active, !this.delegate.singlePane && desktopChat === undefined);
		this.updateInfoContext();
	}

	focusDraftPicker(picker: 'workspace' | 'environment'): void {
		const view = this.activeAgentView;
		if (!this.agentViewsVisible || !view || this.detachedViews.has(view) || view.currentSelection.kind !== 'untitled') return;
		view.activeChat.focusDraftPicker?.(picker);
	}

	addContext(attachment: ChatContextAttachment): void {
		const view = this.desktopChatView ?? this.activeAgentView;
		if (!view)
			throw new Error(
				localize('sessions.handoff.noActiveChat', 'Agents Window has no active chat for the draft.'),
			);
		view.activeChat.addContext(attachment);
	}

	acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>): Promise<readonly ChatContextAttachment[]> {
		const view = this.activeAgentView;
		if (!view || this.detachedViews.has(view)) return Promise.resolve([]);
		return view.activeChat.acquireContext(prepare);
	}

	appendToDraft(text: string, media?: ChatDraftMedia): void {
		const view = this.desktopChatView ?? this.activeAgentView;
		if (!view)
			throw new Error(
				localize('sessions.handoff.noActiveChat', 'Agents Window has no active chat for the draft.'),
			);
		view.activeChat.appendToDraft(text, media);
	}

	startVoiceConversation(): Promise<void> {
		const view = this.desktopChatView ?? this.activeAgentView;
		if (!view) return Promise.reject(new Error(localize('agentsVoice.noChat', 'Open a Chat before starting voice.')));
		return view.activeChat.startVoiceConversation();
	}

	async captureActiveDraft(): Promise<
		{ readonly draft: NonNullable<IOpenAgentsWindowOptions['draft']>; clear(): void; } | undefined
	> {
		await this.switching;
		return this.activeAgentView?.activeChat.captureDraft();
	}

	restoreDraft(draft: NonNullable<IOpenAgentsWindowOptions['draft']>): void {
		if (!this.activeAgentView)
			throw new Error(
				localize('sessions.handoff.noActiveChat', 'Agents Window has no active chat for the draft.'),
			);
		this.activeAgentView.activeChat.restoreDraft(draft);
		if (this.visible) this.activeAgentView.focus();
	}

	updatePanes(panes: readonly ISessionGridPane[], activePane: ISessionGridPane | undefined): void {
		if (activePane?.chatSource !== undefined) {
			this.renderSource(activePane, panes);
			this.markActiveViewViewed();
			return;
		}
		this.renderSource(undefined);
		const selections: SessionsViewSelection[] = [];
		let active: SessionsViewSelection | undefined;
		const previousKey = this.mountedPanes.size === 1 ? this.mountedPanes.keys().next().value : undefined;
		this.mountedPanes.clear();
		for (const pane of panes) {
			const selection = pane.selection.get();
			if (!selection) continue;
			this.mountedPanes.set(sessionViewSelectionKey(selection), pane);
			selections.push(selection);
			if (pane === activePane) active = selection;
		}
		// Materializing a draft changes its identity, not its view or live input.
		for (const [key, view] of [...this.entries]) {
			const selection = view.currentSelection;
			if (selection.kind === 'session') continue;
			const materialized = this.sessionService.getSessionReplacement(selection.session.untitledSessionId);
			const id = view.activeChat.sessionId ?? materialized?.sessionId;
			const target = selection.session.forkSource
				? selections.find(candidate => candidate.kind === 'session' && candidate.active.session.sessionId === id && candidate.active.threadId === materialized?.threadId)
				: undefined;
			const destination = target ? sessionViewSelectionKey(target) : !selection.session.forkSource && id ? sessionKey(id) : undefined;
			if (!destination || key === destination || this.entries.has(destination)) continue;
			this.entries.delete(key);
			this.entries.set(destination, view);
		}
		this.empty.update(this.sessionService.state, this.sessionService.error);
		const replaced = selections.length === 1 && selections[0].kind === 'session' ? previousKey : undefined;
		const desired = this.mountedPanes;
		const focused = this.content.ownerDocument.activeElement;
		const transferFocus = this.agentViewsVisible && this.activeAgentView?.element.contains(focused)
			&& !desired.has(sessionViewSelectionKey(this.activeAgentView.currentSelection));
		const removed: AgentSessionView[] = [];
		for (const [key, view] of this.recentViews) {
			if (!this.canRetainView(view)) {
				this.recentViews.delete(key);
				removed.push(view);
			}
		}
		for (const [key, view] of this.entries) {
			const detached = this.detachedViews.get(view);
			if (desired.has(key)) {
				if (detached) detached.closeRequested = false;
				continue;
			}
			if (detached) {
				const current = view.currentSelection;
				const id =
					view.activeChat.sessionId ??
					(current.kind === 'untitled'
						? this.sessionService.getSessionReplacement(current.session.untitledSessionId)
							?.sessionId
						: undefined);
				const session = id
					? getActiveSessionById(this.sessionService, id)
					: undefined;
				if (session) {
					const selection = view.currentSelection;
					const thread = selection.kind === 'session'
						? session.chats.get().find(chat => chat.isArchived.get() === false && chat.threadId === selection.active.threadId)
						: getMainChat(session, session.chats.get().filter(chat => chat.isArchived.get() === false));
					if (thread) {
						const sideThread = selection.kind === 'session' ? selection.sideThread : undefined;
						view.openSession({ kind: 'session', active: { session, threadId: thread.threadId }, sideThread });
						detached.closeRequested = false;
						detached.mount.setTitle(session.title.get());
						continue;
					}
				}
				const selection = view.currentSelection;
				if (
					!id &&
					selection.kind === 'untitled' &&
					this.sessionService.untitledSessions.some(
						session => session.untitledSessionId === selection.session.untitledSessionId,
					)
				)
					continue;
				// An archive can race an unsaved editor in the same window. Leave the last
				// chat mounted until unload and only retry after the chat returns to the catalog.
				if (selection.kind === 'session') {
					detached.closeRequested ||= detached.mount.closeWindowIfLastChat();
					if (detached.closeRequested) continue;
				}
			}
			this.entries.delete(key);
			if (key === replaced && !detached && this.canRetainView(view)) {
				view.setVisible(false);
				this.recentViews.set(key, view);
			} else {
				removed.push(view);
			}
		}
		for (const selection of selections) {
			const id = sessionViewSelectionKey(selection);
			const view = this.getOrCreateView(selection);
			view.openSession(selection);
			const popup = this.detachedViews.get(view)?.mount;
			if (popup) {
				const title = selection.kind === 'session' ? selection.active.session.title.get() : selection.session.title;
				popup.setTitle(title);
			}
			view.element.classList.toggle('last-slot', selection === selections.at(-1));
		}
		this.activeAgentView = active ? this.entries.get(sessionViewSelectionKey(active)) : undefined;
		this.reconcileGrid();
		for (const key of desired.keys()) {
			const view = this.entries.get(key)!;
			if (!this.detachedViews.has(view)) view.setVisible(this.isAgentViewVisible(view));
		}
		while (this.recentViews.size > 2) {
			const [key, view] = this.recentViews.entries().next().value!;
			this.recentViews.delete(key);
			removed.push(view);
		}
		for (const view of removed) {
			this.detachedViews.get(view)?.mount.close();
			view.dispose();
		}
		this.markActiveViewViewed();
		if (transferFocus && this.activeAgentView && !this.detachedViews.has(this.activeAgentView)) {
			this.activeAgentView.focus();
		}
	}

	private canRetainView(view: AgentSessionView): boolean {
		const selection = view.currentSelection;
		if (selection.kind !== 'session') return false;
		const { session, threadId } = selection.active;
		return this.sessionService.sessions.some(current => current.sessionId === session.sessionId && current.isArchived.get() === false
			&& current.chats.get().some(chat => chat.threadId === threadId && chat.isArchived.get() === false));
	}

	private getOrCreateView(selection: SessionsViewSelection): AgentSessionView {
		const id = sessionViewSelectionKey(selection);
		const existing = this.entries.get(id);
		if (existing) return existing;
		const kind = this.mountedPanes.has(id) ? this.kind : selection.kind === 'session' ? getSessionWindowMode(selection.active.session) : 'code';
		const recent = this.recentViews.get(id);
		if (recent) {
			this.recentViews.delete(id);
			if (recent.currentSelection.kind === 'session' && selection.kind === 'session' && recent.currentSelection.active.threadId === selection.active.threadId) {
				recent.setConversationKind(kind);
				this.entries.set(id, recent);
				return recent;
			}
			recent.dispose();
		}
		const view = new SessionView(this.content, {
			selection,
			kind,
			contentWidth: this.chatContentWidth,
			createPane: (kind, container, panelId, selected) => this.createPane(kind, container, panelId, selected),
			bindPane: bindAgentSession,
			shouldRecreatePane: (previous, next) => previous.kind === 'untitled' && next.kind === 'untitled'
				&& previous.session.providerId !== next.session.providerId,
			activateSelection: selected => {
				const pane = this.mountedPanes.get(sessionViewSelectionKey(selected));
				if (pane) this.focusPaneEmitter.fire(pane.id);
			},
			closeSelection: selected => {
				this.sessions.closeVisibleSelection(selected);
				this.focus();
			},
		});
		setDisposableOwner(view, this);
		this.entries.set(id, view);
		return view;
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.updateContentVisibility();
		this.markActiveViewViewed();
	}

	private isAgentViewVisible(view: AgentSessionView): boolean {
		return this.agentViewsVisible && (!this.delegate.singlePane || view === this.activeAgentView);
	}

	private updateContentVisibility(): void {
		for (const pane of this.desktopPanes) this.chatViews.get(chatPaneKey(pane))?.setVisible(this.visible && (!this.delegate.singlePane || pane === this.renderedSource.get()));
		this.grid.setVisible(this.visible);
		this.splitActive.set(this.visible && !this.delegate.singlePane && (this.desktopChatView ? this.desktopPanes.length : this.mountedPanes.size) > 1 && this.activeGridPane !== undefined);
		for (const view of this.entries.values()) {
			if (!this.detachedViews.has(view)) view.setVisible(this.isAgentViewVisible(view));
		}
		this.updateInfoContext();
	}

	layout(dimension: IDimension): void {
		// Reconciliation already lays out new slots. Flex changes arrive via the
		// grid observer even when the outer allocation stays the same.
		if (this.lastHostSize?.width === dimension.width && this.lastHostSize.height === dimension.height) return;
		const bounds = this.grid.element.getBoundingClientRect();
		if (bounds.width && bounds.height && this.grid.element.ownerDocument.defaultView?.ResizeObserver) this.lastHostSize = dimension;
		this.grid.layout(bounds.width || dimension.width, bounds.height || dimension.height);
	}

	private get activeInfoPane(): ISessionsConversationPane | undefined {
		const view = this.activeAgentView;
		if (!this.agentViewsVisible || !view || this.detachedViews.has(view)) return undefined;
		const pane = view.activeChat;
		return pane.toggleInfo ? pane : undefined;
	}

	private updateInfoContext(): void {
		const pane = this.activeInfoPane;
		this.contextKeys.bufferChangeEvents(() => {
			this.infoAvailable.set(pane !== undefined);
			this.infoVisible.set(pane?.infoVisible ?? false);
		});
	}

	private createPane(
		kind: SessionsConversationKind,
		container: HTMLElement,
		panelId: string,
		selection: SessionsViewSelection,
	): ISessionsConversationPane {
		if (kind === 'chat') return this.delegate.createChatPane(container, panelId, selection);
		return this.chatViewsFactory.createSessionChatView(container, {
			panelId, selection, createNewSession: () => this.sessions.openNewSession(), onDidChangeInfo: () => this.updateInfoContext(),
		});
	}
}

function bindAgentSession(pane: ISessionsConversationPane, selection: SessionsViewSelection): void {
	if (selection.kind === 'session') {
		void pane.model.selectThread(selection.active).catch(error => console.error('Failed to select Sessions Chat thread', error));
	} else {
		pane.model.selectUntitledSession(selection.session);
	}
	const title = selection.kind === 'session' ? selection.active.session.title.get() : selection.session.title;
	pane.element.setAttribute('aria-label', title.trim() || localize('sessions.conversation.editorName', 'Session'));
}

class SessionsChatEmptyView extends Disposable implements IView {
	readonly onDidChange = Event.None;
	readonly element: HTMLDivElement;
	readonly minimumWidth = 0;
	readonly maximumWidth = Number.POSITIVE_INFINITY;
	readonly minimumHeight = 0;
	readonly maximumHeight = Number.POSITIVE_INFINITY;
	private readonly heading: HTMLHeadingElement;
	private readonly description: HTMLParagraphElement;

	constructor(
		container: HTMLElement,
		private readonly welcomeComplete: () => boolean,
	) {
		super();
		const ownerDocument = container.ownerDocument;
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-sessions-chat-view-empty';
		this.heading = h(ownerDocument, 'h2');
		this.description = h(ownerDocument, 'p');
		this.element.append(this.heading, this.description);
		container.append(this.element);
		this.update('ready', undefined);
	}

	layout(): void { }

	update(state: ISessionsManagementService['state'], error: string | undefined): void {
		this.element.setAttribute('aria-busy', String(state === 'loading'));
		if (state === 'loading') {
			this.heading.textContent = localize('sessions.empty.loading', 'Loading sessions');
			this.description.textContent = localize('sessions.empty.restoring', 'Restoring your agent workspace…');
		} else if (error) {
			this.heading.textContent = localize('sessions.empty.unavailable', 'Sessions unavailable');
			this.description.textContent = error;
		} else {
			this.heading.textContent = this.welcomeComplete()
				? localize('sessions.empty.returning', 'Open a session')
				: localize('sessions.empty.welcome', 'Start a code session');
			this.description.textContent = this.welcomeComplete()
				? localize('sessions.empty.select', 'Select a session from the sidebar, or create a new one.')
				: localize(
					'sessions.empty.begin',
					'Create a session to plan, implement, or review work with the coding agent.',
				);
		}
	}
}

function sessionKey(sessionId: SessionId): string {
	return `session:${sessionId}`;
}

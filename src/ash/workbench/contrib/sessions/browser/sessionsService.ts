import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { type ISessionHost, MainWindowSessionHost } from '../../../services/sessions/browser/sessionHost.js';
import { type ISessionGridPane, SessionGridPane, SessionGridPaneKind } from '../../../services/sessions/browser/sessionGridPane.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { canceled, isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import type { ISessionsPartService } from '../../../services/sessions/browser/sessionsPartService.js';
import { Disposable, DisposableStore, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { autorun, derived, observableSignalFromEvent, observableValue, transaction, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { chatVersionGroups, chatVersionStorageKey } from './chat/chatVersions.js';
import { SessionsNavigation, type SessionNavigationIntent } from './sessionNavigation.js';
import { hasNewChatDraftState, hasPendingChatDraft, readNewChatDraftState, writeNewChatDraftState } from '../common/newChatDraftState.js';
import { isWeb } from '../../../../base/common/platform.js';
import { getSessionWindowMode, type ISession, type ISessionComposerState, type ModelRef, type SessionId, type ThreadId } from '../../../services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../services/sessions/common/workspaceSelection.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { WELCOME_COMPLETE_KEY } from '../../../services/sessions/common/welcome.js';
import { ICustomViewService } from './customView.js';
import type { AgentWindowMode } from '../../../services/sessions/common/agentWindowService.js';
import { ASH_CHAT_SOURCE, sessionDraftInputId, SHOW_ASH_CHAT_COMMAND } from '../../../services/sessions/common/chatWorkspace.js';
import { ClosedItemHistory } from './closedItemHistory.js';
import { SessionsRecencyHistory, type SessionRecencyEntry } from '../../../services/sessions/browser/sessionsRecencyHistory.js';
import { type SessionsChatModelPreference, type StoredChatSelection, loadChatSelection, loadSessionGridState, saveChatSelection, saveSessionGridState, storedReference, type ISessionGridState } from '../../../services/sessions/browser/sessionGridState.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../common/agentHostSessionsProvider.js';
import { VisibleSessions, referenceForSelection, referenceKey, type SessionSlotPlacement, type SessionsViewReference, type SessionsViewSelection } from '../../../services/sessions/browser/visibleSessions.js';

export type { SessionsChatModelPreference, StoredChatSelection } from '../../../services/sessions/browser/sessionGridState.js';

export interface IOpenSessionOptions {
	readonly reveal?: 'code';
}

/** Owns window-local visibility, active selection, and navigation history. */
export interface ISessionsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly onDidToggleSessionStickiness: Event<{ readonly session: ISession; readonly sticky: boolean; }>;
	toggleSessionStickiness(): void;
	readonly codeHost: ISessionHost;
	readonly codePanes: IObservable<readonly ISessionGridPane[]>;
	readonly compactPane: ChatVersionPane;
	readonly gridHost: ISessionHost;
	readonly activePane: IObservable<ISessionGridPane | undefined>;
	readonly panes: IObservable<readonly ISessionGridPane[]>;
	/** Changes for explicit conversation and covering Custom View navigation. */
	readonly navigationRevision: number;
	/** Entry composition supplies replay operations; this service remains the sole history owner. */
	recordEntryNavigation(id: string, open: () => Promise<void>, conversation: boolean): void;
	readonly canNavigateBack: boolean;
	readonly canNavigateForward: boolean;
	readonly recentSessions: readonly SessionRecencyEntry[];
	/** The draft currently visible in the active composer, if any. */
	readonly editingDraftId: IObservable<string | undefined>;
	readonly chatSelection: IObservable<(StoredChatSelection & { readonly recoveredFromThreadId?: ThreadId; }) | undefined>;
	restoreChatSelection(selection?: StoredChatSelection): Promise<void>;
	openChatDraft(model?: ModelRef, prepare?: (draftId: string) => void): void;
	/** Retire a confirmed missing thread only if the window is still displaying it. */
	recoverMissingThread(sessionId: SessionId, threadId: ThreadId, model?: ModelRef): boolean;
	selectChatThread(sessionId: SessionId, threadId: ThreadId, pane?: ChatVersionPane): void;
	openChatVersion(pane: ChatVersionPane, threadId: ThreadId, toSide: boolean): Promise<void>;
	closeChatPane(pane: ChatVersionPane): void;
	setChatModelPreference(preference: SessionsChatModelPreference, pane?: ChatVersionPane): void;
	getLastViewedAt(entry: SessionRecencyEntry, reader?: IReader): number | undefined;
	markVisibleThreadViewed(entry: SessionRecencyEntry): void;
	initialize(): Promise<void>;
	openNewChatInSession(): Promise<void>;
	/** Archives the source and replaces its grid slot unless navigation has moved on. */
	clearChat(sessionId: SessionId, threadId: ThreadId, signal?: AbortSignal): Promise<ISessionComposerState | undefined>;
	openThread(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions & { readonly sideBySide?: boolean; }): Promise<void>;
	openSession(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions): Promise<void>;
	openUntitledSession(untitledSessionId: string, options?: IOpenSessionOptions): Promise<void>;
	openNewSession(title?: string, options?: { readonly mode?: AgentWindowMode; readonly sideBySide?: boolean; readonly source?: 'restore'; readonly providerId?: string; readonly workspace?: SessionWorkspaceSelection; readonly devContainer?: boolean; readonly projectId?: string; readonly forkSource?: ISessionComposerState['forkSource']; }): ISessionComposerState;
	setChatSource(sourceId: string | undefined): void;
	activateSelection(selection: SessionsViewSelection, options?: { readonly source: 'restore' | 'history'; }): void;
	closeVisibleSelection(selection: SessionsViewSelection): void;
	/** Release a displaced empty composer once no other surface needs it. */
	discardUnusedDraft(draftId: string): void;
	reopenLastClosedItem(): Promise<void>;
	openPreviousSession(): Promise<void>;
	openNextSession(): Promise<void>;
}

export class ChatVersionPane extends SessionGridPane {
	readonly reference = observableValue<(StoredChatSelection & { readonly recoveredFromThreadId?: ThreadId; }) | undefined>(this, undefined);

	constructor(draft: ISessionsManagementService['getDraftSession']) {
		super(SessionGridPaneKind.Slot, draft, ASH_CHAT_SOURCE);
	}
}

export const ISessionsService = createServiceIdentifier<ISessionsService>('sessionsService');

type SessionPlacement = SessionSlotPlacement | 'focus';
type ChatThreadSelection = Extract<StoredChatSelection, { kind: 'thread'; }>;

type NavigationEntry = (SessionsViewReference | { readonly kind: 'customView'; readonly id: string; readonly state?: string; readonly coveredVisit?: string; } | { readonly kind: 'entry'; readonly id: string; readonly open: () => Promise<void>; }) & { readonly reveal?: () => Promise<void>; };

/** Window-local view state layered over the canonical Session model service. */
export class SessionsService extends Disposable implements ISessionsService {
	declare readonly _serviceBrand: undefined;
	private readonly sessionService: ISessionsManagementService;
	private readonly _onDidChange = this._register(new Emitter<void>());
	private readonly slots = new VisibleSessions(reference => this.resolve(reference), id => this.sessionService.getDraftSession(id));
	private readonly webGrids = new Map<AgentWindowMode, ReturnType<VisibleSessions['snapshot']>>();
	private readonly agentWindowMode = observableValue<AgentWindowMode>(this, 'chat');
	private readonly conversationVisible = observableValue(this, true);
	private readonly recency: SessionsRecencyHistory;
	private readonly closedItems = new ClosedItemHistory();
	readonly editingDraftId: ISessionsService['editingDraftId'];
	private isDraftRetained?: (id: string) => boolean;
	private readonly navigation = new SessionsNavigation<NavigationEntry>(
		navigationKey,
		entry => entry.kind === 'customView' || entry.kind === 'entry' || this.resolve(entry) !== undefined,
		(entry, previous, token) => this.openHistoryEntry(entry, previous, token),
		() => this._onDidChange.fire(),
	);
	private _navigationRevision = 0;
	private entryNavigation: { id: string; open: () => Promise<void>; } | undefined;
	private conversationNavigation: (() => Promise<void>) | undefined;
	private initialized = false;
	private readonly storedState: ISessionGridState | undefined;
	private readonly activeChatPane = observableValue(this, this.createChatPane());
	private readonly chatPanes = observableValue<readonly ChatVersionPane[]>(this, [this.activeChatPane.get()]);
	get compactPane(): ChatVersionPane { return this.activeChatPane.get(); }
	readonly chatSelection = derived(reader => this.activeChatPane.read(reader).reference.read(reader));
	private checkingChat: ChatThreadSelection | undefined;
	private readonly chatCatalog;

	private readonly threadOpenFinished = this._register(new Emitter<{
		readonly outcome: 'opened' | 'superseded' | 'cancelled' | 'failed';
		readonly durationMs: number;
		readonly preparationMs?: number;
		readonly activationMs?: number;
		readonly sideBySide: boolean;
	}>());
	readonly onDidFinishThreadOpen = this.threadOpenFinished.event;

	readonly onDidChange = this._onDidChange.event;

	constructor(
		storageMode: AgentWindowMode | undefined,
		@ISessionsManagementService sessionService: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@ICommandService private readonly commands: ICommandService,
	) {
		// Validate persisted input before allocating subscriptions that a failed constructor cannot release.
		const storedState = loadSessionGridState(storage);
		super();
		this._register(toDisposable(() => this.navigation.cancelNavigation()));
		this.sessionService = sessionService;
		this.compactPane.reference.set(loadChatSelection(storage), undefined);
		this.chatCatalog = observableSignalFromEvent(this, sessionService.onDidChange);
		this._register(autorun(reader => {
			for (const pane of this.chatPanes.read(reader)) pane.show(this.resolveCompactSelection(reader, pane));
		}));
		this.editingDraftId = derived(reader => {
			if (!this.conversationVisible.read(reader) || customViews.activeCustomView.read(reader)) return undefined;
			const pane = this.activePane.read(reader);
			if (pane === this.compactPane) {
				const compact = this.chatSelection.read(reader);
				return compact?.kind === 'draft' ? compact.id : undefined;
			}
			const active = pane?.selection.read(reader);
			return active?.kind === 'untitled' ? active.session.untitledSessionId : undefined;
		});
		this.recency = new SessionsRecencyHistory(storage, storageMode);
		this.storedState = storedState;
		this._register(storage.onWillSaveState(() => this.saveState()));
		this._register(sessionService.onDidDeleteSession(id => this.forgetSession(id)));
		this._register(sessionService.onDidChange(() => this.syncFromSessionService()));
		this.syncFromSessionService();
		this._register(autorun(reader => {
			const opening = customViews.activeCustomViewOpen.read(reader);
			if (!opening) return;
			// A custom-view open supersedes an in-flight Thread open without changing the covered selection.
			this._navigationRevision++;
			const covered = opening.descriptor.preserveCoveredWorkspace;
			const entry = {
				kind: 'customView', id: opening.descriptor.id, state: opening.state,
				coveredVisit: covered ? navigationKey(this.navigation.current) : undefined,
				reveal: covered ? undefined : this.entryNavigation?.open,
			} as const;
			if (opening.source === 'explicit' && !covered) this.recency.markOpened(entry);
			if (opening.source !== 'history' && (opening.source !== 'restore' || this.initialized)) this.navigation.recordOpened(entry, opening.source === 'explicit' ? 'explicit' : 'automatic');
			this._onDidChange.fire();
		}));
	}

	get recentSessions(): readonly SessionRecencyEntry[] { return this.recency.entries.filter((entry): entry is SessionRecencyEntry => !('kind' in entry)); }
	getLastViewedAt(entry: SessionRecencyEntry, reader?: IReader): number | undefined { return this.recency.getLastViewedAt(entry, reader); }

	markVisibleThreadViewed(entry: SessionRecencyEntry): void {
		const session = this.sessionService.getSession(entry.sessionId);
		if (session?.isArchived.get()) return;
		const thread = session?.chats.get().find(candidate => candidate.threadId === entry.threadId && candidate.isArchived.get() === false);
		if (thread) {
			// Record the activity seen in this window, even when the provider's clock differs from ours.
			const management = thread.management.get() ?? (session?.mainChat.get() === thread ? session.management.get() : undefined);
			this.recency.markViewed(entry, Math.max(thread.updatedAt.get()?.getTime() ?? 0, management?.statusChangedAtUnixMs ?? 0));
		}
	}
	get navigationRevision(): number { return this._navigationRevision; }

	private readonly presentation = observableValue<{ part: ISessionsPartService; source?: ISessionGridPane; deferred?: boolean; } | undefined>(this, undefined);

	/** Restore Code selections without mounting their composers before the desktop entry chooses a source. */
	deferInitialPanes(): IDisposable {
		const initial = this.presentation.get();
		if (isWeb || !initial || initial.source || initial.deferred || this.slots.hasSlots) return Disposable.None;
		const pending = { part: initial.part, deferred: true };
		this.presentation.set(pending);
		return toDisposable(() => {
			// A custom entry may not select a source. Never overwrite a later selection or reattach a disposed Part.
			if (this.presentation.get() === pending) this.presentation.set(initial);
		});
	}

	/** The Part is created after the model and can be released independently. */
	attachPart(part: ISessionsPartService): IDisposable {
		if (this.presentation.get()) throw new Error('Sessions Part already attached');
		const binding = new DisposableStore();
		binding.add(toDisposable(() => this.presentation.set(undefined)));
		try {
			this.presentation.set({ part });
			binding.add(part.onDidFocusPane(id => {
				const pane = this.panes.get().find(candidate => candidate.id === id);
				if (pane instanceof ChatVersionPane) return this.activateChatPane(pane);
				const selection = pane?.selection.get();
				if (selection) this.activateSelection(selection);
			}));
			binding.add(autorun(reader => {
				const presentation = this.presentation.read(reader);
				if (presentation?.deferred) return;
				const source = presentation?.source;
				if (source) {
					const active = this.activePane.read(reader)!;
					active.selection.read(reader);
					part.updatePanes(this.panes.read(reader), active);
					return;
				}
				// VisibleSessions publishes a fresh array for every selection transaction.
				// Listening to retiring panes separately can expose a cleared draft before
				// its replacement arrives and dispose the composer during its first send.
				part.updatePanes(this.slots.panes.read(reader), this.slots.activePane.get());
			}));
			return binding;
		} catch (error) {
			binding.dispose();
			throw error;
		}
	}

	readonly codeHost = new MainWindowSessionHost(this.slots.activePane);
	readonly codePanes = this.slots.panes;
	private createChatPane(): ChatVersionPane {
		return new ChatVersionPane(id => this.sessionService.getDraftSession(id));
	}

	readonly activePane = derived(reader => {
		const presentation = this.presentation.read(reader);
		// Restored selection is available before the window registers its Chat sources.
		if (presentation?.source instanceof ChatVersionPane || (!presentation && this.agentWindowMode.read(reader) === 'chat' && this.chatSelection.read(reader))) {
			return this.activeChatPane.read(reader);
		}
		return presentation?.source ?? this.slots.activePane.read(reader);
	});
	private readonly stickiness = this._register(new Emitter<{ session: ISession; sticky: boolean; }>());
	readonly onDidToggleSessionStickiness = this.stickiness.event;

	toggleSessionStickiness(): void {
		const pane = this.activePane.get();
		if (!pane) return;
		const session = pane.session.get();
		const previous = pane.sticky.get();
		pane.toggleSticky();
		const sticky = pane.sticky.get();
		if (session && previous !== sticky) this.stickiness.fire({ session, sticky });
	}

	readonly gridHost = new MainWindowSessionHost(this.activePane);
	readonly panes = derived(reader => {
		const active = this.activePane.read(reader);
		if (active instanceof ChatVersionPane) return this.chatPanes.read(reader);
		return active?.chatSource !== undefined ? [active] : this.slots.panes.read(reader);
	});

	setChatSource(sourceId: string | undefined): void {
		const presentation = this.presentation.get();
		if (!presentation) throw new Error('Sessions Part is not attached');
		if (!presentation.deferred && presentation.source?.chatSource === sourceId) return;
		const { part } = presentation;
		if (sourceId === undefined) {
			this.presentation.set({ part });
			return;
		}
		const source = sourceId === ASH_CHAT_SOURCE ? this.compactPane : new SessionGridPane(SessionGridPaneKind.Slot, () => undefined, sourceId);
		part.prepareChatSource(source);
		this.presentation.set({ part, source });
	}

	private get activeSelection(): SessionsViewSelection | undefined { return this.slots.activePane.get()?.selection.get(); }
	get canNavigateBack(): boolean { return this.navigation.canGoBack; }
	get canNavigateForward(): boolean { return this.navigation.canGoForward; }

	private resolveCompactSelection(reader?: IReader, pane = this.compactPane): SessionsViewSelection | undefined {
		const reference = pane.reference.read(reader);
		this.chatCatalog.read(reader);
		if (reference?.kind === 'draft') {
			const session = this.sessionService.untitledSessions.find(draft => draft.untitledSessionId === reference.id);
			return session ? { kind: 'untitled', session } : undefined;
		}
		if (reference?.kind === 'thread') {
			const session = this.sessionService.getSession(reference.sessionId);
			if (session && session.backendSessionId === undefined && getSessionWindowMode(session) === 'chat' && session.isArchived.get() === false
				&& session.chats.get().some(chat => chat.threadId === reference.threadId && chat.isArchived.get() === false)) {
				return { kind: 'session', active: { session, threadId: reference.threadId } };
			}
		}
		return undefined;
	}

	async restoreChatSelection(selection?: StoredChatSelection): Promise<void> {
		if (selection) this.setChatSelection(selection);
		const reference = this.chatSelection.get();
		if (reference?.kind === 'thread') {
			await this.sessionService.initialize();
			await this.sessionService.resolveSessions?.([reference.sessionId]);
			if (this.isDisposed || this.chatSelection.get() !== reference || this.resolveCompactSelection()) return;
			if (!this.sessionService.primaryCatalogReady) {
				throw new Error(this.sessionService.error ?? localize('sessions.chat.ashHistoryUnavailable', 'This chat is unavailable in Ash Chat.'));
			}
		}
		if (this.resolveCompactSelection()) return;
		if (reference?.kind === 'draft') {
			const stored = this.storedState?.drafts.find(draft => draft.untitledSessionId === reference.id && draft.mode === 'chat');
			this.sessionService.restoreUntitledSession(stored ?? {
				untitledSessionId: reference.id, title: '', mode: 'chat', providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				workspace: { type: 'current' }, model: reference.model, reasoningEffortSelection: reference.effort, agent: undefined,
			});
		} else {
			this.createChatDraft(reference?.model, undefined, reference);
		}
	}

	openChatDraft(model?: ModelRef, prepare?: (draftId: string) => void): void {
		this.createChatDraft(model, prepare);
	}

	private createChatDraft(model?: ModelRef, prepare?: (draftId: string) => void, recoverFrom?: ChatThreadSelection): void {
		if (recoverFrom && this.chatSelection.get() !== recoverFrom) return;
		const draft = this.sessionService.createNewSession('', { type: 'current' }, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { mode: 'chat' }).composer!;
		try {
			if (model) this.sessionService.setUntitledSessionModel(draft.untitledSessionId, model);
			if (recoverFrom?.effort) this.sessionService.setUntitledSessionReasoningEffort(draft.untitledSessionId, recoverFrom.effort);
			if (recoverFrom) {
				// Startup can precede creation of the live composer.
				try {
					const input = readNewChatDraftState(this.storage, `ash-chat:${recoverFrom.threadId}`);
					if (input) writeNewChatDraftState(this.storage, input, sessionDraftInputId(draft));
				} catch (error) {
					// Keep the original stored input if unreadable, and still let the live composer transfer.
					onUnexpectedError(error);
				}
			}
			prepare?.(draft.untitledSessionId);
			this.setChatSelection({ kind: 'draft', id: draft.untitledSessionId, model, effort: recoverFrom?.effort }, recoverFrom?.threadId);
		} catch (error) {
			this.sessionService.discardUntitledSession(draft.untitledSessionId);
			throw error;
		}
	}

	private findChatPane(sessionId: SessionId, threadId: ThreadId): ChatVersionPane | undefined {
		return this.chatPanes.get().find(pane => {
			const ref = pane.reference.get();
			return ref?.kind === 'thread' && ref.sessionId === sessionId && ref.threadId === threadId;
		});
	}

	private activateChatPane(pane: ChatVersionPane): void {
		if (this.compactPane === pane) return;
		const reference = pane.reference.get();
		if (reference) this.persistChatSelection(reference);
		this.activeChatPane.set(pane);
	}

	closeChatPane(pane: ChatVersionPane): void {
		const panes = this.chatPanes.get();
		const index = panes.indexOf(pane);
		if (panes.length < 2 || index < 0) return;
		transaction(tx => {
			this.chatPanes.set(panes.filter(item => item !== pane), tx);
			if (this.compactPane === pane) this.activateChatPane(panes[index + 1] ?? panes[index - 1]);
		});
		if (this.activePane.get() === this.compactPane) this.presentation.get()?.part.focusPane(this.compactPane);
	}

	/** Only revisions share the sidebar identity. Forks and unrelated chats leave the comparison. */
	private isChatVersion(pane: ChatVersionPane, sessionId: SessionId, threadId: ThreadId): boolean {
		const ref = pane.reference.get();
		if (ref?.kind !== 'thread' || ref.sessionId !== sessionId) return false;
		if (ref.threadId === threadId) return true;
		const session = this.sessionService.getSession(sessionId);
		return !!session && chatVersionGroups(session).some(({ versions }) =>
			versions.some(chat => chat.threadId === ref.threadId) && versions.some(chat => chat.threadId === threadId));
	}

	async openChatVersion(pane: ChatVersionPane, threadId: ThreadId, toSide: boolean): Promise<void> {
		const ref = pane.reference.get();
		const presentation = this.presentation.get();
		if (ref?.kind !== 'thread' || !presentation || !this.panes.get().includes(pane)) return;
		await this.sessionService.prepareThread(ref.sessionId, threadId);
		if (this.isDisposed || presentation !== this.presentation.get() || !this.panes.get().includes(pane)
			|| pane.reference.get() !== ref || !this.isChatVersion(pane, ref.sessionId, threadId)) return;
		let target = this.findChatPane(ref.sessionId, threadId);
		if (!target && toSide) {
			const next = this.createChatPane();
			next.reference.set({ kind: 'thread', sessionId: ref.sessionId, threadId });
			const selection = this.resolveCompactSelection(undefined, next);
			if (!selection) return;
			next.show(selection);
			presentation.part.prepareChatSource(next);
			const panes = this.chatPanes.get();
			const index = panes.indexOf(pane) + 1;
			transaction(tx => {
				this.chatPanes.set([...panes.slice(0, index), next, ...panes.slice(index)], tx);
				this.activateChatPane(next);
			});
			target = next;
		} else if (!target) {
			this.selectChatThread(ref.sessionId, threadId, pane);
			// A retry may finish after focus moved to a sibling composer.
			if (this.compactPane !== pane) return;
			target = pane;
		}
		this.activateChatPane(target);
		presentation.part.focusPane(target);
	}

	selectChatThread(sessionId: SessionId, threadId: ThreadId, pane = this.compactPane): void {
		if (!this.chatPanes.get().includes(pane)) return;
		const visible = this.findChatPane(sessionId, threadId);
		if (visible) return this.activateChatPane(visible);
		this.setChatSelection({ kind: 'thread', sessionId, threadId }, undefined, pane);
	}

	setChatModelPreference(preference: SessionsChatModelPreference, pane = this.compactPane): void {
		const current = pane.reference.get();
		if (current && this.chatPanes.get().includes(pane)) {
			const { recoveredFromThreadId: _source, ...selection } = current;
			this.setChatSelection({ ...selection, model: preference.model, effort: preference.effort }, undefined, pane);
		}
	}

	private persistChatSelection(selection: StoredChatSelection): void {
		if (selection.kind === 'thread') {
			const session = this.sessionService.getSession(selection.sessionId);
			const group = session && chatVersionGroups(session).find(({ versions }) =>
				versions.length > 1 && versions.some(chat => chat.threadId === selection.threadId));
			if (group) this.storage.store(chatVersionStorageKey(selection.sessionId, group.source), selection.threadId, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		saveChatSelection(this.storage, selection);
	}

	private setChatSelection(selection: StoredChatSelection, recoveredFromThreadId?: ThreadId, pane = this.compactPane): void {
		const previous = pane.reference.get();
		const collapse = this.chatPanes.get().length > 1 && (selection.kind !== 'thread' || !this.isChatVersion(pane, selection.sessionId, selection.threadId));
		if (pane === this.compactPane || collapse) this.persistChatSelection(selection);
		transaction(tx => {
			if (collapse) {
				this.chatPanes.set([pane], tx);
				this.activeChatPane.set(pane, tx);
			}
			// Only a live input needs the transfer source. Never persist the invalidated identity.
			pane.reference.set(recoveredFromThreadId ? { ...selection, recoveredFromThreadId } : selection, tx);
		});
		if (previous?.kind === 'draft' && (selection.kind !== 'draft' || selection.id !== previous.id)) {
			this.discardUnusedDraft(previous.id);
		}
	}

	setAgentWindowMode(mode: AgentWindowMode): void {
		const previous = this.agentWindowMode.get();
		if (previous === mode) return;
		this.agentWindowMode.set(mode);
		this._navigationRevision++;
		// On the web both surfaces use the same grid. Desktop retains a separate Chat pane.
		if (isWeb && this.initialized && !CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
			const selected = this.activeSelection;
			const owner = selected?.kind === 'session' ? getSessionWindowMode(selected.active.session) : selected?.session.mode;
			if (owner !== mode) {
				this.webGrids.set(previous, this.slots.snapshot());
				const saved = this.webGrids.get(mode);
				this.slots.restore(saved?.references.map(reference => this.materializedReference(reference)) ?? [], saved?.active ?? 0, this.catalogUnavailable);
				if (this.activeSelection) this.updateManagementSelection(referenceForSelection(this.activeSelection));
				else if (!this.slots.hasSlots) this.openNewSession(undefined, { mode, source: 'restore' });
				this.saveState();
			}
		}
		this._onDidChange.fire();
	}

	async initialize(): Promise<void> {
		await this.sessionService.initialize();
		if (!this.initialized && this.storedState && !this.slots.hasSlots && !this.isDisposed) {
			await this.sessionService.resolveSessions?.(this.storedState.visible.flatMap(entry => entry.kind === 'session' ? [entry.sessionId] : []));
		}
		if (this.isDisposed) return;
		if (!this.initialized) {
			let restoredNavigation = false;
			const visibleDrafts = new Set(this.storedState?.visible.flatMap(entry => entry.kind === 'untitled' ? [entry.session.untitledSessionId] : []));
			for (const draft of this.storedState?.drafts ?? []) {
				// Previous builds persisted even abandoned blank pages.
				if (!visibleDrafts.has(draft.untitledSessionId) && !this.keepDraft(draft)) continue;
				if (!this.sessionService.untitledSessions.some(current => current.untitledSessionId === draft.untitledSessionId)) {
					this.sessionService.restoreUntitledSession(draft);
				}
			}
			// An explicit choice made while the catalog loads supersedes the saved arrangement.
			if (this.storedState && !this.slots.hasSlots) {
				const saved = this.storedState;
				this.slots.restore(saved.visible.map(storedReference), saved.active, this.catalogUnavailable);
				const active = this.activeSelection;
				if (active) {
					const current = referenceForSelection(active);
					const previous = [...this.recency.entries].reverse().map(entry =>
						'kind' in entry ? entry : { kind: 'session' as const, sessionId: entry.sessionId, threadId: entry.threadId });
					const opening = this.customViews.activeCustomViewOpen.get();
					const currentDestination = opening
						? { kind: 'customView' as const, id: opening.descriptor.id, state: opening.state }
						: current;
					restoredNavigation = this.navigation.restorePreviousVisits(previous, currentDestination);
					if (!restoredNavigation && !opening) this.navigation.recordOpened(current);
				}
			}

			const restored = activeSelection(this.sessionService, isWeb ? this.agentWindowMode.get() : 'code');
			const alreadyOpen = restored && this.slots.find(reference => referenceKey(reference) === selectionKey(restored));
			if (!this.storedState && restored && !alreadyOpen && !this.activeSelection) {
				this.select(restored, 'open', 'automatic');
			}
			if (this.activeSelection && this.sessionService.state !== 'error') {
				this.activate(referenceForSelection(this.activeSelection), 'focus', 'automatic');
			}
			// Restoring drafts emits catalog changes; none may persist an incomplete arrangement.
			this.initialized = true;
			const opening = this.customViews.activeCustomViewOpen.get();
			if (!restoredNavigation && opening?.source === 'restore') {
				if (this.activeSelection) this.navigation.recordOpened(referenceForSelection(this.activeSelection));
				this.navigation.recordOpened({ kind: 'customView', id: opening.descriptor.id, state: opening.state });
			}
		}
		this.syncFromSessionService();
	}

	openSession(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions): Promise<void> {
		return this.openReference({ kind: 'session', sessionId, threadId }, options);
	}
	async openNewChatInSession(): Promise<void> {
		const content = this.gridHost.content.get();
		if (content.kind !== 'chat') return;
		const { session } = content;
		if (session.isArchived.get() || !session.capabilities.get().supportsMultipleChats) return;
		const pane = this.activePane.get();
		const revision = this.navigationRevision;
		const chat = await this.sessionService.createNewChatInSession(session);
		if (revision !== this.navigationRevision || pane !== this.activePane.get() || this.gridHost.chat.get() !== content.chat) return;
		if (pane === this.compactPane) this.selectChatThread(session.sessionId, chat.threadId);
		else await this.openThread(session.sessionId, chat.threadId);
	}

	async openAshChat(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const catalog = this.sessionService;
		const session = await catalog.readCatalog(sessionId);
		if (!session || getSessionWindowMode(session) !== 'chat' || session.backendSessionId !== undefined || session.isArchived.get() !== false
			|| !session.chats.get().some(thread => thread.threadId === threadId && thread.isArchived.get() === false)) {
			throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
		}
		await catalog.prepareThread(sessionId, threadId);
		this.selectChatThread(sessionId, threadId);
		await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
	}

	async openThread(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions & { readonly sideBySide?: boolean; }): Promise<void> {
		this.navigation.cancelNavigation();
		const revision = ++this._navigationRevision;
		const started = performance.now();
		const sideBySide = options?.sideBySide === true;
		let outcome: 'opened' | 'superseded' | 'cancelled' | 'failed' = 'superseded';
		let preparedAt: number | undefined;
		let activationMs: number | undefined;
		try {
			await this.sessionService.prepareThread(sessionId, threadId);
			preparedAt = performance.now();
			if (this.isDisposed) throw canceled();
			if (revision !== this._navigationRevision
				|| !this.resolve({ kind: 'session', sessionId, threadId })) return;
			const sideThread = sideBySide && this.slots.find(reference =>
				reference.kind === 'session' && reference.sessionId === sessionId && reference.threadId !== threadId);
			this.activate({ kind: 'session', sessionId, threadId, ...(sideThread ? { sideThread: true } : {}) }, sideBySide ? 'add' : 'open');
			if (options?.reveal === 'code') await this.commands.executeCommand('sessions.open.code', 'conversation');
			activationMs = Math.round(performance.now() - preparedAt);
			outcome = 'opened';
		} catch (error) {
			outcome = isCancellationError(error) ? 'cancelled' : 'failed';
			throw error;
		} finally {
			this.threadOpenFinished.fire({ outcome, durationMs: Math.round(performance.now() - started), preparationMs: preparedAt === undefined ? undefined : Math.round(preparedAt - started), activationMs, sideBySide });
		}
	}
	async openUntitledSession(untitledSessionId: string, options?: IOpenSessionOptions): Promise<void> {
		if (this.isDisposed) return;
		if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)
			&& this.sessionService.untitledSessions.some(draft => draft.untitledSessionId === untitledSessionId && draft.mode === 'chat')) {
			const current = this.chatSelection.get();
			if (current?.kind !== 'draft' || current.id !== untitledSessionId) this.setChatSelection({ kind: 'draft', id: untitledSessionId });
			await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
			return;
		}
		await this.openReference({ kind: 'untitled', untitledSessionId }, options);
	}
	async clearChat(sessionId: SessionId, threadId: ThreadId, signal?: AbortSignal): Promise<ISessionComposerState | undefined> {
		const source = this.activeSelection;
		if (source?.kind !== 'session' || source.active.session.sessionId !== sessionId || source.active.threadId !== threadId) throw canceled();
		const revision = this.navigationRevision;
		const { references, active } = this.slots.snapshot();
		const target = await this.sessionService.resolveNewSessionTarget(source.active.session);
		if (this.isDisposed || signal?.aborted || revision !== this.navigationRevision
			|| this.sessionService.getSession(sessionId) !== source.active.session) throw canceled();
		await this.sessionService.archiveChat(sessionId, threadId);
		// Archiving retires the source input. Only a newer navigation supersedes its replacement.
		if (this.isDisposed || revision !== this.navigationRevision) return;
		const index = references.slice(0, active).filter(reference => this.resolve(reference)).length;
		const session = this.sessionService.createNewSession(undefined, target.workspace, target.providerId, true, undefined, target).composer!;
		this.select({ kind: 'untitled', session }, { index, replacedBy: referenceForSelection(source) });
		return session;
	}

	openNewSession(title?: string, options?: Parameters<ISessionsService['openNewSession']>[1]): ISessionComposerState {
		if (isWeb && !options?.mode) options = { ...options, mode: this.agentWindowMode.get() };
		const session = this.sessionService.createNewSession(title, options?.workspace, options?.providerId, true, options?.forkSource, options).composer!;
		this.select({ kind: 'untitled', session }, options?.sideBySide ? 'add' : 'open', options?.source === 'restore' ? 'automatic' : 'explicit');
		return session;
	}
	activateSelection(selection: SessionsViewSelection, options?: { readonly source: 'restore' | 'history'; }): void {
		this.activate(referenceForSelection(selection), 'focus', options?.source === 'restore' ? 'automatic' : options?.source ?? 'explicit');
	}
	closeVisibleSelection(selection: SessionsViewSelection): void {
		const removed = this.slots.remove(selection, this.activeSelection);
		if (!removed) {
			return;
		}
		this._navigationRevision++;
		const { index, wasActive, replacement } = removed;
		const reference = referenceForSelection(selection);
		if (reference.kind === 'session') {
			if (wasActive && !this.customViews.activeCustomView.get()) this.recency.markViewed(reference);
			this.closedItems.recordClosedItem(reference, index);
		}
		if (selection.kind === 'untitled') {
			this.sessionService.discardUntitledSession(selection.session.untitledSessionId);
		}
		if (wasActive && replacement) this.activate(replacement, 'focus', 'automatic');
		else if (wasActive) {
			const session = this.sessionService.createNewSession().composer!;
			this.select({ kind: 'untitled', session }, 'open', 'automatic');
		}
		this.slots.publish(this.catalogUnavailable);
		this.saveState();
		this._onDidChange.fire();
		if (selection.kind === 'untitled') {
			// Clear persisted input after the closed composer has been released.
			writeNewChatDraftState(this.storage, undefined, sessionDraftInputId(selection.session));
		}
	}

	setDraftRetention(isRetained: (id: string) => boolean): void {
		this.isDraftRetained = isRetained;
	}

	private keepDraft(draft: ISessionComposerState): boolean {
		const compact = this.chatSelection.get();
		const input = sessionDraftInputId(draft);
		// Named tasks and forks have their own navigation targets even before input.
		return !!draft.forkSource || (!draft.automaticTitle && !!draft.title.trim())
			|| (compact?.kind === 'draft' && compact.id === draft.untitledSessionId)
			|| hasNewChatDraftState(this.storage, input) || hasPendingChatDraft(this.storage, input)
			|| !!this.isDraftRetained?.(draft.untitledSessionId);
	}

	discardUnusedDraft(draftId: string): void {
		if (this.slots.find(reference => reference.kind === 'untitled' && reference.untitledSessionId === draftId)) return;
		const draft = this.sessionService.untitledSessions.find(session => session.untitledSessionId === draftId);
		if (!draft || this.keepDraft(draft)) return;
		this.sessionService.discardUntitledSession(draftId, { onlyIfParked: true });
		if (!this.sessionService.untitledSessions.some(session => session.untitledSessionId === draftId)) {
			this.navigation.removeWhere(entry => entry.kind === 'untitled' && entry.untitledSessionId === draftId);
		}
	}

	async reopenLastClosedItem(): Promise<void> {
		const item = this.closedItems.lastClosedItem;
		if (!item) {
			return;
		}
		const { reference, index, replacedBy } = item;
		if (!this.resolve(reference)) {
			if (!this.catalogUnavailable) {
				this.closedItems.clear(item);
			}
			return;
		}
		if (!this.resolve(reference)) return;
		const revision = ++this._navigationRevision;
		await this.sessionService.prepareThread(reference.sessionId, reference.threadId);
		if (this.isDisposed || this._navigationRevision !== revision || !this.resolve(reference)) {
			return;
		}
		this.activate(reference, replacedBy ? { index, replacedBy: this.materializedReference(replacedBy) } : index);
		this.closedItems.clear(item);
	}

	recordEntryNavigation(id: string, open: () => Promise<void>, conversation: boolean): void {
		const initial = !this.entryNavigation;
		const changed = this.entryNavigation?.id !== id || this.navigation.current?.kind === 'customView';
		this.entryNavigation = { id, open };
		this.conversationVisible.set(conversation);
		if (conversation) this.conversationNavigation = open;
		if (!changed) return;
		this._navigationRevision++;
		const entry = { kind: 'entry', id, open } as const;
		// The first shell composition describes the startup selection rather than a second visit to it.
		const replaced = initial && conversation && this.navigation.replaceCurrent(entry, current =>
			current.kind !== 'entry' && current.kind !== 'customView' && referenceKey(current) === selectionKey(this.activeSelection));
		if (!replaced) this.navigation.recordOpened(entry);
		this._onDidChange.fire();
	}

	async openPreviousSession(): Promise<void> {
		if (this.canNavigateBack) await this.navigateHistory(() => this.navigation.goBack());
	}
	async openNextSession(): Promise<void> {
		if (this.canNavigateForward) await this.navigateHistory(() => this.navigation.goForward());
	}

	private async navigateHistory(navigate: () => Promise<void>): Promise<void> {
		const current = this.customViews.activeCustomViewOpen.get();
		if (current?.descriptor.confirmLeave) {
			if (!await current.descriptor.confirmLeave() || current !== this.customViews.activeCustomViewOpen.get()) return;
		}
		await navigate();
	}

	recoverMissingThread(sessionId: SessionId, threadId: ThreadId, model?: ModelRef): boolean {
		if (!this.findChatPane(sessionId, threadId)
			&& !this.slots.find(entry => entry.kind === 'session' && entry.sessionId === sessionId && entry.threadId === threadId)) return false;
		this.forgetSession(sessionId, threadId, model);
		return true;
	}

	private forgetSession(sessionId: SessionId, threadId?: ThreadId, model?: ModelRef): void {
		const matches = (entry: NavigationEntry) => entry.kind === 'session' && entry.sessionId === sessionId
			&& (threadId === undefined || entry.threadId === threadId);
		const chat = this.chatSelection.get();
		const missing = threadId && this.findChatPane(sessionId, threadId);
		if (missing) this.closeChatPane(missing);
		const closed = this.closedItems.lastClosedItem;
		if (closed && matches(closed.reference)) this.closedItems.clear(closed);
		this.recency.remove(sessionId, threadId);
		const currentVisit = this.navigation.current;
		this.navigation.removeWhere(matches);
		transaction(tx => {
			if (!this.slots.removeUnavailable(matches, this.catalogUnavailable, tx)) return;
			const fallback = this.activeSelection;
			if (fallback) {
				const reference = referenceForSelection(fallback);
				this.updateManagementSelection(reference);
				if (currentVisit && matches(currentVisit)) this.navigation.recordOpened({ ...reference, reveal: this.conversationNavigation });
			} else if (!this.slots.hasSlots) {
				this.openNewSession(undefined, { source: 'restore' });
			}
		});
		if (chat?.kind === 'thread' && chat.sessionId === sessionId && (threadId === undefined || chat.threadId === threadId)) {
			this.createChatDraft(chat.model ?? model, undefined, chat);
		}
		this.saveState();
		this._onDidChange.fire();
	}

	private async checkChatSelection(reference: ChatThreadSelection): Promise<void> {
		this.checkingChat = reference;
		try {
			// Let the catalog observable settle, then resolve rows outside the loaded page.
			await Promise.resolve();
			if (this.isDisposed || this.chatSelection.get() !== reference || !this.sessionService.primaryCatalogReady || this.resolveCompactSelection()) return;
			await this.sessionService.resolveSessions?.([reference.sessionId]);
			if (this.isDisposed || this.chatSelection.get() !== reference || !this.sessionService.primaryCatalogReady || this.resolveCompactSelection()) return;
			this.createChatDraft(reference.model, undefined, reference);
		} finally {
			if (this.checkingChat === reference) this.checkingChat = undefined;
		}
	}

	private syncFromSessionService(): void {
		const chat = this.chatSelection.get();
		const promoted = chat?.kind === 'draft' ? this.sessionService.getSessionReplacement(chat.id) : undefined;
		if (promoted) this.setChatSelection({ kind: 'thread', sessionId: promoted.sessionId, threadId: promoted.threadId, model: chat?.model, effort: chat?.effort });
		if (chat?.kind === 'thread' && this.initialized && this.sessionService.primaryCatalogReady && this.checkingChat !== chat && !this.resolveCompactSelection()) {
			void this.checkChatSelection(chat).catch(onUnexpectedError);
		}
		if (this.sessionService.sessions.length && !this.storage.getBoolean(WELCOME_COMPLETE_KEY, StorageScope.PROFILE, false)) {
			this.storage.store(WELCOME_COMPLETE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
		}
		// Catalog changes refresh identities without changing the foreground selection.
		this.navigation.updateEntries(reference => reference.kind === 'customView' || reference.kind === 'entry' ? reference : { ...this.materializedReference(reference), reveal: reference.reveal });
		const before = this.activeSelection;
		this.slots.refresh(reference => this.materializedReference(reference), this.catalogUnavailable);
		const after = this.activeSelection;
		if (before?.kind === 'untitled' && after?.kind === 'session' && !this.customViews.activeCustomView.get()) {
			const materialized = this.materializedReference(referenceForSelection(before));
			if (materialized.kind === 'session' && referenceKey(materialized) === selectionKey(after)) {
				this.recency.markOpened({ sessionId: materialized.sessionId, threadId: materialized.threadId });
			}
		}
		this.saveState();
		this._onDidChange.fire();
	}

	private saveState(): void {
		// Initial catalog loading must not replace a saved arrangement with an incomplete list.
		if (!this.initialized) {
			return;
		}
		saveSessionGridState(this.storage, this.slots.snapshot(), this.sessionService.untitledSessions);
	}

	private materializedReference(reference: SessionsViewReference): SessionsViewReference {
		const active = reference.kind === 'untitled' ? this.sessionService.getSessionReplacement(reference.untitledSessionId) : undefined;
		return active ? { kind: 'session', sessionId: active.sessionId, threadId: active.threadId, ...(active.sideThread ? { sideThread: true } : {}) } : reference;
	}

	private select(selection: SessionsViewSelection, mode: SessionPlacement = 'open', intent: SessionNavigationIntent = 'explicit'): void {
		this._navigationRevision++;
		const reference = referenceForSelection(selection);
		const previous = this.activeSelection;
		const covered = this.customViews.activeCustomView.get() !== undefined;
		if (!covered && previous?.kind === 'session' && selectionKey(previous) !== selectionKey(selection)) {
			this.recency.markViewed({ sessionId: previous.active.session.sessionId, threadId: previous.active.threadId });
		}
		if (covered && intent === 'automatic' && this.customViews.activeCustomViewOpen.get()?.source === 'restore') {
			// A restored view in an otherwise empty window covers the startup draft, rather than visiting it.
			this.navigation.insertBeforeInitialVisit(reference, entry => entry.kind === 'customView');
		}
		transaction(tx => {
			const displaced = this.slots.select(reference, mode === 'focus' ? 'open' : mode, this.catalogUnavailable, tx);
			if (intent !== 'automatic') this.customViews.hideCustomView(tx);
			if (intent === 'explicit' && mode === 'open' && displaced?.reference.kind === 'session') {
				this.closedItems.recordClosedItem(displaced.reference, displaced.index, reference);
			}
		});
		if (previous?.kind === 'untitled' && selectionKey(previous) !== selectionKey(selection)) {
			this.discardUnusedDraft(previous.session.untitledSessionId);
		}
		if (intent === 'explicit' || !(covered && intent === 'automatic') && (covered || selectionKey(previous) !== selectionKey(selection))) {
			this.navigation.recordOpened({ ...reference, reveal: this.conversationNavigation }, intent);
		}
		if (intent === 'explicit' && reference.kind === 'session') {
			this.recency.markOpened({ sessionId: reference.sessionId, threadId: reference.threadId });
		}
		this.saveState();
		this._onDidChange.fire();
	}

	private get catalogUnavailable(): boolean {
		return this.sessionService.state === 'loading' || this.sessionService.state === 'error';
	}

	private async openHistoryEntry(entry: NavigationEntry, previous: NavigationEntry, token: CancellationToken): Promise<boolean> {
		if (previous.kind === 'customView' && previous.coveredVisit === navigationKey(entry)
			&& entry.kind !== 'customView' && this.customViews.activeCustomView.get()?.id === previous.id) {
			this.customViews.hideCustomView();
			return true;
		}
		if (entry.kind === 'entry') {
			await entry.open();
			return true;
		}
		await entry.reveal?.();
		if (token.isCancellationRequested || this.isDisposed) return false;
		if (entry.kind !== 'customView') {
			return this.activate(entry, 'open', 'history');
		}
		this.customViews.showCustomView(entry.id, { source: 'history', state: entry.state });
		return this.customViews.activeCustomView.get()?.id === entry.id
			&& this.customViews.activeCustomViewOpen.get()?.state === entry.state;
	}

	private async openReference(reference: SessionsViewReference, options: IOpenSessionOptions | undefined): Promise<void> {
		if (options?.reveal === 'code' && !this.resolve(reference)) return;
		if (!this.isDisposed && this.activate(reference) && options?.reveal === 'code') {
			await this.commands.executeCommand('sessions.open.code', 'conversation');
		}
	}

	private activate(reference: SessionsViewReference, mode: SessionPlacement = 'open', intent: SessionNavigationIntent = 'explicit'): boolean {
		// Ordinary navigation to an already visible side Thread keeps that slot.
		const visible = this.slots.find(candidate => referenceKey(candidate) === referenceKey(reference)) ?? reference;
		if (!this.resolve(visible)) return false;
		this.updateManagementSelection(visible);
		const current = this.resolve(visible);
		if (!current) return false;
		this.select(current, mode, intent);
		return true;
	}

	private updateManagementSelection(reference: SessionsViewReference): void {
		if (reference.kind === 'session') this.sessionService.selectThread(reference.sessionId, reference.threadId);
		else this.sessionService.selectUntitledSession(reference.untitledSessionId);
	}

	private resolve(reference: SessionsViewReference | undefined): SessionsViewSelection | undefined {
		if (!reference) return undefined;
		if (reference.kind === 'untitled') {
			const session = this.sessionService.untitledSessions.find(candidate => candidate.untitledSessionId === reference.untitledSessionId);
			return session ? { kind: 'untitled', session } : undefined;
		}
		const session = this.sessionService.getSession(reference.sessionId);
		if (session && getSessionWindowMode(session) === 'chat' && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) return undefined;
		const thread = session?.getChat(reference.threadId);
		if (!session || session.isArchived.get() || !thread || thread.isArchived.get() !== false) return undefined;
		return { kind: 'session', active: { session, threadId: thread.threadId }, ...(reference.sideThread ? { sideThread: true } : {}) };
	}
}

function activeSelection(sessionService: ISessionsManagementService, mode: AgentWindowMode): SessionsViewSelection | undefined {
	const untitled = sessionService.activeUntitledSession;
	if (untitled) return { kind: 'untitled', session: untitled };
	const active = sessionService.active;
	if (active && getSessionWindowMode(active.session) !== mode) return undefined;
	return active?.session.isArchived.get() === false && active.session.chats.get().some(thread => thread.threadId === active.threadId && thread.isArchived.get() === false)
		? { kind: 'session', active }
		: undefined;
}

function selectionKey(selection: SessionsViewSelection | undefined): string | undefined {
	return selection ? referenceKey(referenceForSelection(selection)) : undefined;
}

function navigationKey(entry: NavigationEntry | undefined): string | undefined {
	if (entry?.kind === 'entry') return `entry:${entry.id}`;
	return entry?.kind === 'customView' ? `customView:${JSON.stringify([entry.id, entry.state])}` : referenceKey(entry);
}

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { IBrowserViewService } from '../../../../platform/browserView/common/browserView.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { StorageScope, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { BrowserEditorInput } from '../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IBrowserViewWorkbenchService, type IBrowserViewFilterContext } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { findAgentNode, type AgentTreeNode, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import { getSessionById, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAgentWindowService, type IConversationWorkingSet } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { AgentWindowModeContext, SessionBrowserTabsAvailableContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { parseEditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';
import { EditorInputSerializers, UnknownEditorInputSerializerError } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import { LEGACY_CODE_BROWSER_STATE_KEY } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';

type SessionReference = { readonly kind: 'session' | 'untitled'; readonly id: string; };
type BrowserOwner = SessionReference | ({ readonly kind: 'conversation'; } & IConversationWorkingSet);

export async function restoreLegacyCodeBrowserEditors(editor: EditorParts, storage: IStorageService): Promise<void> {
	const saved = storage.get(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE);
	if (!saved || editor.groups.some(group => group.inputs.some(input => input.resource.scheme === BrowserViewUri.scheme))) return;
	const state = parseEditorWorkingSet(JSON.parse(saved), Math.max(...editor.groups.map(group => group.id)));
	const group = editor.activeDocumentGroup;
	const selected = state.groups[state.activeGroupIndex]!;
	const active = group.activeInput ? undefined : selected.editors[selected.activeEditorIndex];
	// Import the old browser tabs without appending the old browser-only Grid.
	for (const tab of state.groups.flatMap(item => item.editors)) {
		let input;
		try {
			input = EditorInputSerializers.deserialize(tab.input);
		} catch (error) {
			if (error instanceof UnknownEditorInputSerializerError) continue;
			throw error;
		}
		if (input.resource.scheme !== BrowserViewUri.scheme) continue;
		const options = { pinned: true, preserveFocus: true, inactive: tab !== active && !!group.activeInput, restoring: true };
		await editor.openEditor(input, options, { groupId: group.id });
		group.restoreEditorViewState(input, tab.viewState);
		if (tab.sticky) group.stickEditor(input);
	}
}

// SessionsManagementService replaces the snapshot when membership or agent trees change.
// A single page only needs its own result. Build a shared index for multiple owners.
const threadOwners = new WeakMap<readonly ISession[], Map<string, ISession> | { id: string; session: ISession | undefined; }>();

export function resolveBrowserOwnerSession(management: ISessionsManagementService, ownerId: string): ISession | undefined {
	const root = management.getSession?.(ownerId);
	if (root) { return root; }
	const catalog = management.sessions;
	const cached = threadOwners.get(catalog);
	if (!cached) {
		const session = findBrowserOwner(catalog, ownerId);
		threadOwners.set(catalog, { id: ownerId, session });
		return session;
	}
	if (cached instanceof Map) { return cached.get(ownerId); }
	if (cached.id === ownerId) { return cached.session; }
	const index = new Map<string, ISession>();
	for (const session of catalog) {
		if (!management.getSession) { index.set(session.sessionId, session); }
		for (const chat of session.chats.get()) { index.set(chat.threadId, session); }
		const tree = session.agentTree.get();
		if (tree) { indexAgentThreads(index, session, tree); }
	}
	threadOwners.set(catalog, index);
	return index.get(ownerId);
}

function findBrowserOwner(catalog: readonly ISession[], ownerId: string): ISession | undefined {
	for (const session of catalog) {
		if (session.sessionId === ownerId) { return session; }
		for (const chat of session.chats.get()) {
			if (chat.threadId === ownerId) { return session; }
		}
		if (findAgentNode(session.agentTree.get() ?? [], ownerId)) { return session; }
	}
	return undefined;
}

function indexAgentThreads(index: Map<string, ISession>, session: ISession, nodes: readonly AgentTreeNode[]): void {
	for (const node of nodes) {
		index.set(node.threadId, session);
		indexAgentThreads(index, session, node.children);
	}
}

/** Capture the working-set owner before asynchronous creation can outlive its editor group. */
export class SessionBrowserViewController extends Disposable implements IWorkbenchContribution {
	public static readonly ID = 'workbench.contrib.sessionBrowserViewController';
	private readonly openings = new Set<string>();
	private readonly ownership = new Map<string, BrowserOwner>();
	private readonly closing = new Map<string, Promise<void>>();
	private readonly contextChanges = this._register(new Emitter<void>());
	private readonly editor: EditorParts;

	constructor(
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IBrowserViewWorkbenchService private readonly browsers: IBrowserViewWorkbenchService,
		@IBrowserViewService private readonly pages: IBrowserViewService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IEditorPart editor: IEditorPart,
	) {
		super();
		this.editor = editor as EditorParts;
		this._register(browsers.registerContextualFilter({
			include: (input, context) => this.includes(input, context),
			onDidChange: this.contextChanges.event,
		}));
		this._register(browsers.registerOpenHandler({
			resolveOpenTarget: (owner, target) => owner.type === 'user' && typeof target !== 'object'
				? this.isChat ? entries.resolveConversationBrowserTarget() : this.editor.resolveBrowserEditorTarget()
				: undefined,
			onWillCreateBrowserView: (owner, id, replaces) => {
				if (owner.type !== 'user') return undefined;
				const reference = replaces ? this.owner(replaces) : this.activeOwner();
				this.openings.add(id);
				if (reference) this.ownership.set(id, reference);
				return input => {
					this.openings.delete(id);
					if (!input) { this.ownership.delete(id); }
					this.contextChanges.fire();
				};
			},
			resolveEditorOpenOptions: (input, owner, options, target) => {
				this.reconcile();
				// Agent pages discovered during catalog loading must not enter an unrelated working set.
				if (owner.type === 'agent' && management.state === 'loading') { return false; }
				if (owner.type === 'user' && typeof target === 'object') {
					if (!editor.groups.some(group => group.id === target.groupId) || this.closing.has(input.id)) return false;
					const reference = this.ownership.get(input.id);
					if (reference?.kind === 'conversation') {
						if (!this.includes(input, {})) return false;
						return entries.isConversationBrowserGroup(target.groupId, true) ? undefined : { ...options, inactive: true, preserveFocus: true };
					}
					const mainGroup = this.editor.mainWindowGroups.some(group => group.id === target.groupId);
					if (this.isChat || (mainGroup && !this.editor.isWorkingSetGroup(target.groupId)) || !this.includes(input, {})) {
						return { ...options, inactive: true, preserveFocus: true };
					}
				}
				return this.isChat || !this.includes(input, {}) ? false : undefined;
			},
		}));
		this._register(browsers.onDidChangeBrowserViews(() => this.reconcile()));
		this._register(editor.onDidChangeEditors(event => {
			if (event.kind !== 'groupChanged' || event.event.kind === 'editorOpened' || event.event.kind === 'editorClosed') this.contextChanges.fire();
		}));
		const available = SessionBrowserTabsAvailableContext.bindTo(contexts);
		this._register(toDisposable(() => available.reset()));
		const catalogChanges = observableSignalFromEvent(this, management.onDidChange);
		this._register(autorun(reader => {
			const conversation = entries.conversationBrowserContext.read(reader);
			available.set(!!conversation);
			if (conversation?.draftId && conversation.draftId !== conversation.id) {
				for (const [id, owner] of this.ownership) {
					if (owner.kind === 'conversation' && owner.id === conversation.draftId) {
						this.ownership.set(id, { kind: 'conversation', ...conversation });
					}
				}
			}
			sessions.codeHost.selection.read(reader);
			this.contextChanges.fire();
		}));
		this._register(autorun(reader => {
			catalogChanges.read(reader);
			this.reconcile();
			this.contextChanges.fire();
		}));
	}
	private get isChat(): boolean { return this.contexts.getValue(AgentWindowModeContext.key) === 'chat'; }

	public async onWorkspaceRestored(): Promise<void> {
		await this.browsers.initialize();
		if (this.isDisposed) { return; }
		this.reconcile();
		await Promise.all(this.closing.values());
	}

	private activeOwner(): BrowserOwner | undefined {
		if (!this.isChat) return this.reference(this.sessions.codeHost.selection.get());
		const conversation = this.entries.conversationBrowserContext.get();
		return conversation && { kind: 'conversation', ...conversation };
	}

	private reference(selection: SessionsViewSelection | undefined): SessionReference | undefined {
		if (!selection) { return undefined; }
		return selection.kind === 'session'
			? { kind: 'session', id: selection.active.session.sessionId }
			: { kind: 'untitled', id: selection.session.untitledSessionId };
	}

	private findSession(ownerId: string): SessionReference | undefined {
		const session = resolveBrowserOwnerSession(this.management, ownerId);
		return session ? { kind: 'session', id: session.sessionId } : undefined;
	}

	private owner(input: BrowserEditorInput): BrowserOwner | undefined {
		const pageOwner = input.model?.info.owner;
		const resolved = pageOwner?.type === 'agent' ? this.findSession(pageOwner.sessionId) : undefined;
		let reference = resolved ?? this.ownership.get(input.id);
		if (!reference && pageOwner?.type === 'user' && this.isInWorkingSet(input)) {
			reference = this.activeOwner();
		}
		if (reference?.kind === 'untitled') {
			const created = this.management.getSessionReplacement(reference.id);
			if (created) { reference = { kind: 'session', id: created.sessionId }; }
		}
		if (reference) { this.ownership.set(input.id, reference); }
		return reference;
	}

	private includes(input: BrowserEditorInput, context: IBrowserViewFilterContext): boolean {
		if (this.closing.has(input.id)) { return false; }
		const owner = this.owner(input);
		if (owner?.kind === 'conversation') {
			return context.activeSessionId === undefined && this.isChat && owner.id === this.entries.conversationBrowserContext.get()?.id;
		}
		if (context.activeSessionId === undefined && this.isChat) return false;
		const pageOwner = input.model?.info.owner;
		if (context.activeSessionId === undefined && this.editor.mainWindowGroups.some(group => group.inputs.includes(input))) {
			return this.isInWorkingSet(input);
		}
		if (!owner) return pageOwner?.type === 'agent' || this.openings.has(input.id);
		const active = context.activeSessionId === undefined
			? this.reference(this.sessions.codeHost.selection.get())
			: this.findSession(context.activeSessionId);
		return owner.kind === active?.kind && owner.id === active.id;
	}

	private isInWorkingSet(input: BrowserEditorInput): boolean {
		return this.editor.getToolGroups(candidate => candidate === input).length > 0;
	}

	private isLive(owner: BrowserOwner): boolean {
		if (owner.kind === 'untitled') {
			return this.management.untitledSessions.some(session => session.untitledSessionId === owner.id);
		}
		const thread = owner.kind === 'conversation' ? owner.thread : undefined;
		if (owner.kind === 'conversation' && !thread) return true;
		const id = thread?.sessionId ?? owner.id;
		const session = getSessionById(this.management, id);
		return session?.isArchived.get() === false && (!thread || session.chats.get().some(chat => chat.threadId === thread.threadId && chat.isArchived.get() === false));
	}

	private reconcile(): void {
		if (this.isDisposed) { return; }
		const known = this.browsers.getKnownBrowserViews();
		for (const id of this.ownership.keys()) {
			if (!known.has(id) && !this.openings.has(id)) { this.ownership.delete(id); }
		}
		for (const input of known.values()) {
			const owner = this.owner(input);
			// A failed or incomplete catalog cannot establish that a session was removed.
			if (!owner || this.management.state !== 'ready' || this.closing.has(input.id) || this.isLive(owner)) { continue; }
			// Queue the command before invoking Main: its close notification can arrive synchronously.
			const closing = Promise.resolve().then(() => {
				if (!this.isDisposed && this.browsers.getKnownBrowserView(input.id) === input) {
					return this.pages.destroyBrowserView(input.id);
				}
			}).catch(error => {
				if (!this.isDisposed) { console.error('Failed to close session browser page', error); }
			}).finally(() => { this.closing.delete(input.id); });
			this.closing.set(input.id, closing);
		}
	}

	protected override disposeCore(): void {
		// Window disposal detaches presentation; it does not archive sessions or destroy surviving Main pages.
		this.openings.clear();
		this.ownership.clear();
		super.disposeCore();
	}
}

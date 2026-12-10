import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { IBrowserViewService } from '../../../../platform/browserView/common/browserView.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { StorageScope, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import type { BrowserEditorInput } from '../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IBrowserViewWorkbenchService, type IBrowserViewFilterContext } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import type { AgentTreeNode, ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { EditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';
import { LEGACY_CODE_BROWSER_STATE_KEY } from '../common/sessionBrowserConfiguration.js';

type SessionReference = { readonly kind: 'session' | 'untitled'; readonly id: string; };

export async function restoreLegacyCodeBrowserEditors(editor: EditorParts, storage: IStorageService): Promise<void> {
	const saved = storage.get(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE);
	if (!saved || editor.groups.some(group => group.inputs.some(input => input.resource.scheme === BrowserViewUri.scheme))) return;
	await editor.applyWorkingSet(JSON.parse(saved) as EditorWorkingSet, { preserveFocus: true, preserveGroups: editor.groups.map(group => group.id) });
}

/** Agent page owners can name a root Session, a Chat or any nested Agent Thread. */
export function resolveBrowserOwnerSession(management: ISessionsManagementService, ownerId: string): ISession | undefined {
	const contains = (nodes: readonly AgentTreeNode[]): boolean => nodes.some(node => node.threadId === ownerId || contains(node.children));
	return management.sessions.find(session => session.sessionId === ownerId
		|| session.chats.some(chat => chat.threadId === ownerId) || contains(session.agentTree ?? []));
}

/** Code browser editors use Code working sets. Agent-owned pages retain their Main owner. */
export class SessionBrowserViewController extends Disposable implements IWorkbenchContribution {
	public static readonly ID = 'workbench.contrib.sessionBrowserViewController';
	private readonly openings = new Set<string>();
	private readonly ownership = new Map<string, SessionReference>();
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
			resolveOpenTarget: (owner, target) => owner.type === 'user' && typeof target !== 'object' && !this.isChat
				? this.editor.resolveBrowserEditorTarget() : undefined,
			onWillCreateBrowserView: (owner, id, replaces, target) => {
				if (owner.type !== 'user' || (typeof target === 'object' && entries.isConversationBrowserGroup(target.groupId))
					|| (!replaces && this.isChat)) return undefined;
				const reference = replaces ? this.owner(replaces) : this.reference(sessions.activeSelection);
				const lease = typeof target === 'object' ? this.editor.retainGroupWhileOpening(target.groupId) : undefined;
				this.openings.add(id);
				if (reference) this.ownership.set(id, reference);
				return input => {
					lease?.dispose();
					this.openings.delete(id);
					if (!input) { this.ownership.delete(id); }
				};
			},
			resolveEditorOpenOptions: (input, owner, options, target) => {
				if (owner.type === 'user' && typeof target === 'object' && entries.isConversationBrowserGroup(target.groupId)) return undefined;
				this.reconcile();
				// Agent pages discovered during catalog loading must not enter an unrelated working set.
				if (owner.type === 'agent' && management.state === 'loading') { return false; }
				if (owner.type === 'user' && typeof target === 'object') {
					if (!editor.groups.some(group => group.id === target.groupId) || this.closing.has(input.id)) return false;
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
		const catalogChanges = observableSignalFromEvent(this, management.onDidChange);
		this._register(autorun(reader => {
			catalogChanges.read(reader);
			management.materializedSessions.read(reader);
			sessions.getSelection(reader);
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

	private owner(input: BrowserEditorInput): SessionReference | undefined {
		if (this.entries.isConversationEditor(input.resource)) return undefined;
		const pageOwner = input.model?.info.owner;
		const resolved = pageOwner?.type === 'agent' ? this.findSession(pageOwner.sessionId) : undefined;
		let reference = resolved ?? this.ownership.get(input.id);
		if (!reference && pageOwner?.type === 'user' && !this.isChat && this.isInWorkingSet(input)) {
			reference = this.reference(this.sessions.activeSelection);
		}
		if (reference?.kind === 'untitled') {
			const created = this.management.materializedSessions.get().get(reference.id);
			if (created) { reference = { kind: 'session', id: created.sessionId }; }
		}
		if (reference) { this.ownership.set(input.id, reference); }
		return reference;
	}

	private includes(input: BrowserEditorInput, context: IBrowserViewFilterContext): boolean {
		if (this.closing.has(input.id)) { return false; }
		// Chat has its own filter. For attached pages, the editor group is authoritative in the window.
		if (this.entries.isConversationEditor(input.resource)) return true;
		const pageOwner = input.model?.info.owner;
		if (context.activeSessionId === undefined && this.editor.mainWindowGroups.some(group => group.inputs.includes(input))) {
			return this.isInWorkingSet(input);
		}
		const owner = this.owner(input);
		if (!owner) return pageOwner?.type === 'agent' || this.openings.has(input.id);
		const active = context.activeSessionId === undefined
			? this.reference(this.sessions.activeSelection)
			: this.findSession(context.activeSessionId);
		return owner.kind === active?.kind && owner.id === active.id;
	}

	private isInWorkingSet(input: BrowserEditorInput): boolean {
		return this.editor.getToolGroups(candidate => candidate === input).length > 0;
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
			if (!owner || this.management.state !== 'ready' || this.closing.has(input.id)) { continue; }
			const live = owner.kind === 'session'
				? this.management.sessions.some(session => session.sessionId === owner.id && session.status === 'active')
				: this.management.untitledSessions.some(session => session.untitledSessionId === owner.id);
			if (live) { continue; }
			// Queue the command before invoking Main: its close notification can arrive synchronously.
			const closing = Promise.resolve().then(() => {
				if (!this.isDisposed && this.browsers.getKnownBrowserViews().get(input.id) === input) {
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

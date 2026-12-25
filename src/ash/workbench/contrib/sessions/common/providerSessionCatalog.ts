import { buildAgentHostSessionWorkspace } from './agentHostSessionWorkspace.js';
import { Emitter } from '../../../../base/common/event.js';
import { canceled } from '../../../../base/common/errors.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { runWhenGlobalIdle } from '../../../../base/common/async.js';
import type { SessionArchiveReason, SessionCatalogCursor } from '../../../../platform/agentHost/common/agent.js';
import type { ISessionChangeEvent, ISessionsProvider } from './sessionsProvider.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { transaction } from '../../../../base/common/observable.js';
import { parseSessionIdentity, sessionResourceId, type ISession, type IUntitledChatSession, type ModelRef, type SessionId, type SessionManagementInfo, type ThreadId } from '../../../services/sessions/common/session.js';
import { artifactSource, SessionModel, type ViewedAt } from './sessionModel.js';
import type { IChatService, StartTurnOptions } from '../../../services/chat/common/chatService.js';

interface CatalogContext {
	readonly lastViewed: ViewedAt;
	readonly provider: ISessionsProvider;
	readonly defaultProviderId: string;
	project(session: ISession): ISession;
	backend(session: ISession): ISession;
	assertCurrent(): void;
	readCatalog(id: SessionId, previous?: ISession): Promise<ISession | undefined>;
	subscribe(session: ISession): Promise<ISession>;
	unsubscribe(id: SessionId): Promise<void>;
	refreshed(id: SessionId, session: ISession | undefined): void;
	hydrated(session: ISession): void;
	error(error: unknown): void;
}

/** One catalog per provider. Late pages, detail leases and notifications share its generation. */
export class ProviderSessionCatalog extends Disposable {
	private readonly changes = this._register(new Emitter<ISessionChangeEvent>());
	readonly onDidChangeSessions = this.changes.event;
	private readonly drafts = new Map<string, SessionModel>();
	private readonly replacements = this._register(new Emitter<{ readonly from: ISession; readonly to: ISession; }>());
	readonly onDidReplaceSession = this.replacements.event;

	getDraft(id: string): ISession | undefined { return this.drafts.get(id); }

	updateDraft(draft: IUntitledChatSession): ISession {
		const id = draft.untitledSessionId;
		const target = draft.workspace.type === 'multiple' ? draft.workspace.folders[0]?.target : draft.workspace;
		const candidate = new SessionModel({
			sessionId: id, providerId: this.context.provider.id, title: draft.title, model: draft.model,
			status: 'active', untitled: true, nextApprovalMode: 'manual',
			workspace: target?.type === 'current' ? undefined : buildAgentHostSessionWorkspace(target),
			chats: [{ threadId: id, origin: { type: 'root' }, agentId: draft.agent?.sourceId ?? draft.agent?.name, title: draft.title, status: 'active' }],
		});
		const current = this.drafts.get(id);
		if (current) current.update(candidate);
		else this.drafts.set(id, candidate);
		return current ?? candidate;
	}

	discardDraft(id: string): void { this.drafts.delete(id); }

	promote(id: string, session: ISession): void {
		const from = this.drafts.get(id);
		this.commit(session, true);
		const to = this.getSession(session.sessionId);
		this.drafts.delete(id);
		if (from && to) this.replacements.fire({ from, to });
	}

	private sessionEntries = new Map<SessionId, SessionModel>();
	private readonly removedFromGeneration = new Map<SessionId, 'unlisted' | 'deleted'>();
	private readonly idleHydrations = this._register(new DisposableMap<SessionId, DisposableStore>());
	private readonly pendingRefreshes = new Set<SessionId>();
	private readonly pendingDetailRefreshes = new Set<SessionId>();
	private readonly refreshes = new Map<SessionId, Promise<void>>();
	private readonly hydrating = new Map<SessionId, Promise<void>>();
	private pages: { active?: SessionCatalogCursor; archived?: SessionCatalogCursor | null; } = {};
	private catalogGeneration = 0;
	private attached: CatalogContext | undefined;
	private get context(): CatalogContext {
		if (!this.attached) throw canceled();
		return this.attached;
	}

	attach(context: CatalogContext): IDisposable {
		this.attached = context;
		return toDisposable(() => {
			if (this.attached !== context) return;
			this.attached = undefined;
			this.reset();
			this.pendingRefreshes.clear();
			this.pendingDetailRefreshes.clear();
			this.sessionEntries.clear();
			this.drafts.clear();
			this.pages = {};
		});
	}

	private reset(): void {
		this.catalogGeneration++;
		this.removedFromGeneration.clear();
		this.idleHydrations.clearAndDisposeAll();
		this.hydrating.clear();
		this.refreshes.clear();
	}

	getSessions(): ISession[] { return Array.from(this.sessionEntries.values()); }

	getSession(resource: URI | SessionId): ISession | undefined {
		const draftId = typeof resource === 'string' ? undefined : sessionResourceId(resource, 'draft');
		if (draftId) return this.drafts.get(draftId);
		const id = typeof resource === 'string' ? resource : sessionResourceId(resource);
		return id ? this.sessionEntries.get(id) : undefined;
	}

	private upsert(session: ISession): SessionModel {
		const current = this.sessionEntries.get(session.sessionId);
		if (current) {
			current.update(session);
			return current;
		}
		const model = session instanceof SessionModel && session.providerId === this.context.provider.id ? session
			: SessionModel.from(session, this.context.provider.id);
		model.bindCatalog(this.context.lastViewed);
		this.sessionEntries.set(model.sessionId, model);
		return model;
	}

	private activeSession(id: SessionId): ISession | undefined {
		const session = this.getSession(id);
		return session?.isArchived.get() === false ? session : undefined;
	}

	private isRemoved(id: SessionId): boolean { return this.removedFromGeneration.has(id); }

	deleteSession(id: SessionId): boolean {
		if (this.removedFromGeneration.get(id) === 'deleted') return false;
		this.pendingRefreshes.delete(id);
		this.pendingDetailRefreshes.delete(id);
		this.removeSession(id, 'deleted');
		return true;
	}

	private removeSession(id: SessionId, reason: 'unlisted' | 'deleted'): void {
		this.removedFromGeneration.set(id, reason);
		const session = this.getSession(id);
		if (!session) return;
		this.sessionEntries.delete(id);
		this.changes.fire({ added: [], changed: [], removed: [session] });
	}

	async prepareThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const generation = this.catalogGeneration;
		const current = this.getSession(sessionId);
		const revision = current?.revision;
		let listed = current;
		if (current?.getChat(threadId)?.isArchived.get() !== false) {
			listed = await this.context.readCatalog(sessionId);
			if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
			if (current !== this.getSession(sessionId) || current?.revision !== revision) listed = this.getSession(sessionId);
		}
		if (this.isRemoved(sessionId) || !listed || listed.sessionId !== sessionId || listed.isArchived.get()) throw new Error(`Session is not available: ${sessionId}`);
		if (listed.getChat(threadId)?.isArchived.get() !== false) throw new Error(`Active Session Thread is not available: ${threadId}`);
		this.commit(listed);
		await this.hydrateSession(sessionId);
	}

	async rename(session: ISession, title: string): Promise<void> {
		const { provider, backend, project, assertCurrent } = this.context;
		const generation = this.catalogGeneration;
		const result = await provider.renameSession(backend(session), title);
		assertCurrent();
		if (generation === this.catalogGeneration && this.getSession(session.sessionId) === session) this.commit(project(result));
	}

	async restore(session: ISession, ready: () => Promise<void>): Promise<void> {
		const { provider, backend, project, assertCurrent } = this.context;
		const result = await provider.unarchiveSession(backend(session));
		await ready();
		assertCurrent();
		const current = this.getSession(session.sessionId);
		if (!current) throw canceled();
		if (current.isArchived.get()) this.commit(project(result));
	}

	async finish(session: ISession, state: 'archiving' | 'stopping', reason?: SessionArchiveReason): Promise<void> {
		const { provider, backend, project, assertCurrent } = this.context;
		const target = backend(session);
		const result = state === 'archiving' ? await provider.archiveSession(target, reason) : await provider.stop(target);
		assertCurrent();
		if (this.getSession(session.sessionId) === session) this.commit(project(result));
	}

	publishCreated(session: ISession): void {
		if (!this.getSession(session.sessionId)) this.commit(session, true);
	}

	private commit(session: ISession, first = false): void {
		if (this.isRemoved(session.sessionId)) return;
		const current = this.getSession(session.sessionId);
		if (current === session && !first) return;
		const model = this.upsert(session);
		if (first || !current) this.sessionEntries = new Map([[model.sessionId, model], ...this.sessionEntries]);
		this.changes.fire({ added: current ? [] : [model], changed: current ? [model] : [], removed: [] });
	}

	async reload(active?: ISession): Promise<void> {
		this.reset();
		const generation = this.catalogGeneration;
		const { provider, project } = this.context;
		const versions = new Map(this.getSessions().map(session => [session.sessionId, session.revision]));
		const first = await (provider.listPage ? provider.listPage({ limit: 50, archived: false }) : provider.list().then(sessions => ({ sessions, nextCursor: undefined })));
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		const sessions = first.sessions.map(project);
		if (provider.listPage) {
			const seen = new Set(sessions.map(session => session.sessionId));
			const missing = this.getSessions().filter(old => !seen.has(old.sessionId) && (old.isArchived.get() === true || first.nextCursor || old.agentTree.get() || active === old));
			if (missing.length) sessions.push(...await this.lookup(missing.map(session => session.sessionId)));
			if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
			this.pages = { active: first.nextCursor, archived: null };
		}
		const added: ISession[] = [], changed: ISession[] = [], removed: ISession[] = [];
		const next = new Map<SessionId, SessionModel>();
		transaction(() => {
			for (const session of sessions) {
				const id = session.sessionId;
				if (this.isRemoved(id) || next.has(id)) continue;
				const current = this.sessionEntries.get(id);
				if (current && current.revision !== versions.get(id)) {
					next.set(id, current);
					continue;
				}
				const model = this.upsert(session);
				next.set(id, model);
				(current ? changed : added).push(model);
			}
			for (const [id, current] of this.sessionEntries) {
				if (next.has(id)) continue;
				if (current.revision !== versions.get(id)) next.set(id, current);
				else removed.push(current);
			}
			this.sessionEntries = next;
		});
		this.changes.fire({ added, changed, removed });
	}

	hasMore(archived: boolean): boolean { return this.pages[archived ? 'archived' : 'active'] !== undefined; }

	async loadMore(archived: boolean): Promise<void> {
		const generation = this.catalogGeneration;
		const key = archived ? 'archived' : 'active';
		const cursor = this.pages[key];
		const { provider, project } = this.context;
		if (cursor === undefined || !provider.listPage) return;
		const page = await provider.listPage({ limit: 50, archived, ...(cursor && { after: cursor }) });
		if (generation !== this.catalogGeneration || this.isDisposed) throw canceled();
		if (cursor && page.nextCursor?.sessionId === cursor.sessionId && page.nextCursor.statusChangedAtUnixMs === cursor.statusChangedAtUnixMs) {
			throw new Error('Session catalog cursor did not advance');
		}
		this.pages[key] = page.nextCursor;
		this.append(page.sessions.map(project));
	}

	private async lookup(ids: readonly SessionId[]): Promise<ISession[]> {
		const { provider, defaultProviderId, project, readCatalog } = this.context;
		if (provider.listByIds && ids.length > 1) {
			const result = await provider.listByIds(ids.map(id => parseSessionIdentity(id, defaultProviderId).backendSessionId));
			return result.map(project);
		}
		const found: ISession[] = [];
		for (const id of ids) {
			const session = await readCatalog(id);
			if (session?.sessionId === id) found.push(session);
		}
		return found;
	}

	async resolve(ids: readonly SessionId[]): Promise<void> {
		const generation = this.catalogGeneration;
		const sessions = await this.lookup(ids);
		if (!this.isDisposed && generation === this.catalogGeneration) this.append(sessions);
	}

	private append(sessions: readonly ISession[]): void {
		const added: ISession[] = [];
		for (const session of sessions) {
			if (!this.isRemoved(session.sessionId) && !this.getSession(session.sessionId)) added.push(this.upsert(session));
		}
		if (added.length) this.changes.fire({ added, changed: [], removed: [] });
	}

	invalidate(id: SessionId, detail = false, defer = false): Promise<void> {
		this.pendingRefreshes.add(id);
		if (detail) this.pendingDetailRefreshes.add(id);
		return defer ? Promise.resolve() : this.scheduleRefresh(id);
	}

	flush(): void {
		for (const id of this.pendingRefreshes) void this.scheduleRefresh(id);
	}

	private scheduleRefresh(sessionId: SessionId): Promise<void> {
		const pending = this.refreshes.get(sessionId);
		if (pending) return pending;
		const refresh = this.refreshSession(sessionId).finally(() => {
			if (this.refreshes.get(sessionId) !== refresh) return;
			this.refreshes.delete(sessionId);
			if (this.pendingRefreshes.has(sessionId)) return this.scheduleRefresh(sessionId);
		});
		this.refreshes.set(sessionId, refresh);
		return refresh;
	}

	private async refreshSession(sessionId: SessionId): Promise<void> {
		const generation = this.catalogGeneration;
		try {
			while (this.pendingRefreshes.delete(sessionId)) {
				await this.hydrating.get(sessionId);
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				const current = this.getSession(sessionId);
				// A newer notification can supersede this read before the catalog record changes.
				const revision = current?.revision;
				const superseded = () => this.pendingRefreshes.has(sessionId) || this.getSession(sessionId) !== current || current?.revision !== revision;
				const listed = await this.context.readCatalog(sessionId, current);
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				if (superseded()) {
					this.pendingRefreshes.add(sessionId);
					continue;
				}
				const detailChanged = this.pendingDetailRefreshes.has(sessionId);
				if (current?.agentTree.get() && listed?.isArchived.get() !== false) await this.context.unsubscribe(sessionId);
				const membershipChanged = listed && current && (listed.chats.get().length !== current.chats.get().length
					|| listed.chats.get().some(chat => !current.getChat(chat.threadId)));
				const refreshed = listed && (detailChanged || membershipChanged) && current?.agentTree.get() && listed.isArchived.get() === false
					? await this.context.subscribe(listed)
					: listed;
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				if (superseded()) {
					this.pendingRefreshes.add(sessionId);
					continue;
				}
				this.pendingDetailRefreshes.delete(sessionId);
				if (this.removedFromGeneration.has(sessionId) || sameSession(current, refreshed)) continue;
				if (refreshed) this.commit(refreshed);
				else this.removeSession(sessionId, 'unlisted');
				this.context.refreshed(sessionId, refreshed);
			}
		} catch (error) {
			if (generation === this.catalogGeneration && !this.pendingRefreshes.has(sessionId)) this.context.error(error);
		}
	}

	hydrateSession(sessionId: SessionId, timing: 'immediate' | 'afterNavigation' = 'immediate'): Promise<void> {
		const pending = this.hydrating.get(sessionId);
		if (pending) return pending;
		const generation = this.catalogGeneration;
		const hydrate = (async () => {
			if (timing === 'afterNavigation') {
				// A fast sidebar reply can synchronously refresh the list while the visible Chat is
				// binding history. Start the detail read in idle time, with a deadline for busy windows.
				await new Promise<void>(resolve => {
					const idle = this.idleHydrations.set(sessionId, new DisposableStore());
					idle.add(toDisposable(resolve));
					idle.add(runWhenGlobalIdle(() => this.idleHydrations.deleteAndDispose(sessionId), 100));
				});
				if (this.isDisposed || generation !== this.catalogGeneration) return;
			}
			const current = this.activeSession(sessionId);
			if (!current || current.agentTree.get() && current.chats.get().every(chat => chat.isArchived.get() !== false || chat.ownWorkspace.get() !== undefined)) return;
			const revision = current.revision;
			const session = await this.context.subscribe(current);
			if (this.isDisposed || generation !== this.catalogGeneration) return;
			const latest = this.activeSession(sessionId);
			if (!latest) {
				await this.context.unsubscribe(sessionId);
				return;
			}
			// A newer catalog update owns membership even if an older detail read finishes later.
			if (latest !== current || current.revision !== revision) return;
			this.commit(session);
			this.context.hydrated(session);
		})().catch(error => {
			if (!this.isDisposed && generation === this.catalogGeneration) throw error;
		});
		this.hydrating.set(sessionId, hydrate);
		const finish = (): void => { if (this.hydrating.get(sessionId) === hydrate) this.hydrating.delete(sessionId); };
		void hydrate.then(finish, finish);
		return hydrate;
	}

}

export abstract class SessionsProvider extends Disposable {
	abstract readonly id: string;
	readonly catalog = this._register(new ProviderSessionCatalog());
	readonly onDidChangeSessions = this.catalog.onDidChangeSessions;
	readonly onDidReplaceSession = this.catalog.onDidReplaceSession;

	sendRequest(request: StartTurnOptions, chat: IChatService): Promise<void> {
		return chat.startTurn(request);
	}
	getSessions(): ISession[] { return this.catalog.getSessions(); }
	getSession(resource: URI | SessionId): ISession | undefined { return this.catalog.getSession(resource); }
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}

function sameManagement(left: SessionManagementInfo | undefined, right: SessionManagementInfo | undefined): boolean {
	return left?.status === right?.status && left?.statusChangedAtUnixMs === right?.statusChangedAtUnixMs
		&& left?.activity?.type === right?.activity?.type && left?.activity?.text === right?.activity?.text && left?.summary === right?.summary;
}

function sameSession(left: ISession | undefined, right: ISession | undefined): boolean {
	if (!left || !right) return left === right;
	if (artifactSource(left) !== artifactSource(right) || !structuralEquals(left.fileFolders.get(), right.fileFolders.get()) || !structuralEquals(left.privateWorkspace.get(), right.privateWorkspace.get()) || left.title.get() !== right.title.get() || left.isArchived.get() !== right.isArchived.get() || left.agentTree.get() !== right.agentTree.get() || left.chats.get().length !== right.chats.get().length) return false;
	if (left.nextApprovalMode.get() !== right.nextApprovalMode.get() || !sameManagement(left.management.get(), right.management.get()) || !sameModel(left.model.get(), right.model.get()) || !structuralEquals(left.workspace.get(), right.workspace.get())) return false;
	return left.chats.get().every((chat, index) => {
		const next = right.chats.get()[index];
		return next?.threadId === chat.threadId && next.isArchived.get() === chat.isArchived.get() && next.mode.get()?.id === chat.mode.get()?.id && next.modelId.get() === chat.modelId.get() && next.permissionLevel.get() === chat.permissionLevel.get() && next.title.get() === chat.title.get() && next.recap.get() === chat.recap.get()
			&& next.gitBranch.get() === chat.gitBranch.get() && structuralEquals(next.origin.get(), chat.origin.get())
			&& structuralEquals(next.ownWorkspace.get(), chat.ownWorkspace.get()) && structuralEquals(next.privateWorkspace.get(), chat.privateWorkspace.get())
			&& next.createdAt?.getTime() === chat.createdAt?.getTime() && next.updatedAt.get()?.getTime() === chat.updatedAt.get()?.getTime()
			&& next.executionStatus.get() === chat.executionStatus.get() && sameManagement(next.management.get(), chat.management.get());
	});
}

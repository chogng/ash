import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import { type IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from './agentHostSessionsProvider.js';
import { backendSession, projectSession } from './sessionIdentity.js';
import { copyChat, copySession, createDraftSession, artifactSource, SessionModel, type ViewedAt } from './sessionModel.js';
import { Emitter } from '../../../../base/common/event.js';
import { canceled } from '../../../../base/common/errors.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { runWhenGlobalIdle } from '../../../../base/common/async.js';
import type { SessionArchiveReason, SessionCatalogCursor } from '../../../../platform/agentHost/common/agent.js';
import type { ISessionChangeEvent, ISessionsProvider, ISessionReplacement, SessionRequestOptions } from './sessionsProvider.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { transaction } from '../../../../base/common/observable.js';
import { parseSessionIdentity, threadIdentity, sessionIdentity, sessionResourceId, type ISession, type ISessionComposerState, type ModelRef, type SessionId, type SessionManagementInfo, type ThreadId } from '../../../services/sessions/common/session.js';
import { IChatService } from '../../../services/chat/common/chatService.js';

const windowModePrefix = 'sessions.windowMode.';
export function sessionWindowModeKey(id: SessionId): string { return windowModePrefix + id; }

export function sessionFolderKey(id: SessionId): string { return 'sessions.chatFolder.' + id; }

interface ProviderBinding {
	readonly provider: ISessionsProvider;
	readonly defaultProviderId: string;
	readonly lastViewed: ViewedAt;
	readonly storage?: IStorageService;
	readonly services?: import('../../../../platform/instantiation/common/instantiation.js').IInstantiationService;
}

/** One catalog per provider. Late pages, detail leases and notifications share its generation. */
export class ProviderSessionCatalog extends Disposable {
	private readonly refreshed = this._register(new Emitter<{ id: SessionId; session: ISession | undefined; }>());
	readonly onDidRefresh = this.refreshed.event;
	private readonly hydrated = this._register(new Emitter<ISession>());
	readonly onDidHydrate = this.hydrated.event;
	private readonly errors = this._register(new Emitter<unknown>());
	readonly onDidError = this.errors.event;
	private loading = true;
	private readonly reloaded = this._register(new Emitter<void>());
	readonly onDidReload = this.reloaded.event;
	private loaded = false;
	get hasLoaded(): boolean { return this.loaded; }

	private readonly windowModes = new Map<SessionId, 'chat' | 'code'>();

	private windowMode(id: SessionId): ISession['windowMode'] {
		const mode = this.context.storage?.get(sessionWindowModeKey(id), StorageScope.PROFILE);
		return mode === 'chat' || mode === 'code' ? mode : this.windowModes.get(id);
	}

	recordWindowMode(id: SessionId, mode: 'chat' | 'code'): void {
		const { storage } = this.context;
		if (storage) storage.store(sessionWindowModeKey(id), mode, StorageScope.PROFILE, StorageTarget.MACHINE);
		else this.windowModes.set(id, mode);
		this.updateWindowMode(id);
	}

	private updateWindowMode(id: SessionId): void {
		// A provider notification can publish the session before its creation reply arrives.
		const session = this.getSession(id);
		const windowMode = this.windowMode(id);
		if (session && session.windowMode !== windowMode) {
			this.commit(copySession(session, { windowMode }));
			this.refreshed.fire({ id, session });
		}
	}

	projectCreated(session: ISession, isWorktree: boolean): ISession {
		if (!isWorktree) return this.project(session);
		const projected = this.project(copySession(session, { isWorktree: true }));
		// A catalog notification may already have published a newer, hydrated model.
		const published = this.getSession(projected.sessionId);
		if (published && !published.isWorktree) this.commit(copySession(published, { isWorktree: true }));
		return projected;
	}

	project(session: ISession): ISession {
		const { provider, storage, defaultProviderId } = this.context;
		const projected = projectSession(copySession(session, {
			windowMode: this.windowMode(this.toSessionId(session.sessionId)) ?? session.windowMode,
			capabilities: {
				runsWorktreeCreatedTasks: session.capabilities.get().runsWorktreeCreatedTasks,
				supportsMultipleChats: !!provider.createNewChat, supportsIndependentChatReadState: true,
				supportsRename: true, supportsDelete: true, supportsFork: !!provider.forkChat,
				supportsMoveChat: !!provider.moveChat, supportsChangeDirectory: !!provider.changeDirectory,
			}
		}), provider.id, provider.label, defaultProviderId);
		const workspace = projected.workspace.get();
		if (provider.id !== LOCAL_AGENT_HOST_PROVIDER_ID || workspace?.authorityId !== 'local' || workspace.runtime
			|| storage?.get(sessionFolderKey(projected.sessionId), StorageScope.PROFILE) !== workspace.root) return projected;
		return copySession(projected, {
			workspace: null, privateWorkspace: workspace,
			chats: projected.chats.get().map(chat => {
				const own = chat.ownWorkspace.get();
				return own?.authorityId === 'local' && !own.runtime ? copyChat(chat, { privateWorkspace: own, workspace: null }) : chat;
			}),
		});
	}

	/** Qualify a provider's durable ID using this window's default host. */
	toSessionId(backendSessionId: SessionId): SessionId {
		return sessionIdentity(this.context.provider.id, backendSessionId, this.context.defaultProviderId);
	}

	async readCatalog(sessionId: SessionId, previous?: ISession): Promise<ISession | undefined> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const result = await provider.readCatalog(parseSessionIdentity(sessionId, defaultProviderId).backendSessionId, previous && backendSession(previous, defaultProviderId));
		if (binding !== this.attached) throw canceled();
		return result && this.project(result);
	}

	private async subscribe(session: ISession): Promise<ISession> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const result = await provider.subscribe(backendSession(session, defaultProviderId));
		if (binding !== this.attached) throw canceled();
		return this.project(result);
	}

	unsubscribe(sessionId: SessionId): Promise<void> {
		const { provider, defaultProviderId } = this.context;
		return provider.unsubscribe(parseSessionIdentity(sessionId, defaultProviderId).backendSessionId);
	}

	private readonly changes = this._register(new Emitter<ISessionChangeEvent>());
	readonly onDidChangeSessions = this.changes.event;
	private readonly drafts = new Map<string, SessionModel>();
	private readonly replacements = this._register(new Emitter<ISessionReplacement>());
	readonly onDidReplaceSession = this.replacements.event;

	sendRequest(sessionId: SessionId, resource: URI, options: SessionRequestOptions): Promise<void> {
		const target = LocalChatSessionUri.parse(resource);
		const { provider, services, defaultProviderId } = this.context;
		if (!target || target.sessionId !== sessionId || parseSessionIdentity(sessionId, defaultProviderId).providerId !== provider.id) throw canceled();
		const scope = services ?? provider.instantiationService;
		if (!scope) throw canceled();
		const chat = scope.get(IChatService);
		const { delivery, ...input } = options;
		const request = { ...input, sessionId, threadId: target.threadId };
		if (delivery === 'queue') return chat.queueTurn(request);
		if (delivery) return chat.steerTurn({ ...request, turnId: delivery.turnId });
		return chat.startTurn(request);
	}

	updateDraft(draft: ISessionComposerState): ISession {
		const id = draft.untitledSessionId;
		const candidate = createDraftSession(draft, this.context.provider.id);
		const current = this.drafts.get(id);
		if (current) current.update(candidate);
		else this.drafts.set(id, candidate);
		return current ?? candidate;
	}

	discardDraft(id: string): void { this.drafts.delete(id); }

	promote(id: string, session: ISession, threadId: ThreadId, nested: boolean): void {
		const from = this.drafts.get(id);
		this.commit(session, true);
		const to = this.getSession(session.sessionId);
		this.drafts.delete(id);
		const chat = to?.getChat(threadId);
		if (from && to && chat) this.replacements.fire({ from, to, chat, ...(nested && { sideThread: true as const }) });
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
	private attached: ProviderBinding | undefined;
	private get context(): ProviderBinding {
		if (!this.attached) throw canceled();
		return this.attached;
	}

	attach(context: ProviderBinding): IDisposable {
		this.attached = context;
		this.loading = true;
		const modes = context.storage?.onDidChangeValue?.(event => {
			if (event.external && event.scope === StorageScope.PROFILE && event.key.startsWith(windowModePrefix)) {
				this.updateWindowMode(event.key.slice(windowModePrefix.length));
			}
		});
		const listener = context.provider.onDidChangeSession(({ sessionId, detailChanged }) => {
			void this.invalidate(this.toSessionId(sessionId), detailChanged, this.loading);
		});
		return toDisposable(() => {
			listener.dispose();
			modes?.dispose();
			if (this.attached !== context) return;
			this.attached = undefined;
			this.reset();
			this.pendingRefreshes.clear();
			this.pendingDetailRefreshes.clear();
			this.sessionEntries.clear();
			this.windowModes.clear();
			this.drafts.clear();
			this.pages = {};
		});
	}

	private reset(): void {
		this.catalogGeneration++;
		this.loaded = false;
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
		this.windowModes.delete(id);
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

	async attachCreatedChat(owner: ISession, backendId: ThreadId, result: ISession) {
		const id = threadIdentity(owner.providerId, backendId, this.context.defaultProviderId);
		const projected = this.project(result);
		if (projected.sessionId !== owner.sessionId || !projected.getChat(id)) throw canceled();
		// The create reply may predate another notification. Keep the existing hydrated siblings.
		if (!owner.getChat(id)) this.commit(copySession(owner, { chats: [...owner.chats.get(), projected.getChat(id)!] }));
		await this.hydrateSession(owner.sessionId);
		const chat = owner.getChat(id);
		if (!chat || chat.isArchived.get() || this.getSession(owner.sessionId) !== owner) throw canceled();
		return chat;
	}

	async prepareThread(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		const generation = this.catalogGeneration;
		const current = this.getSession(sessionId);
		const revision = current?.revision;
		let listed = current;
		if (current?.getChat(threadId)?.isArchived.get() !== false) {
			listed = await this.readCatalog(sessionId);
			if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
			if (current !== this.getSession(sessionId) || current?.revision !== revision) listed = this.getSession(sessionId);
		}
		if (this.isRemoved(sessionId) || !listed || listed.sessionId !== sessionId || listed.isArchived.get()) throw new Error(`Session is not available: ${sessionId}`);
		if (listed.getChat(threadId)?.isArchived.get() !== false) throw new Error(`Active Session Thread is not available: ${threadId}`);
		this.commit(listed);
		await this.hydrateSession(sessionId);
	}

	async rename(session: ISession, title: string): Promise<void> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const generation = this.catalogGeneration;
		const result = await provider.renameSession(backendSession(session, defaultProviderId), title);
		if (binding !== this.attached) throw canceled();
		if (generation === this.catalogGeneration && this.getSession(session.sessionId) === session) this.commit(this.project(result));
	}

	async archiveChat(session: ISession, threadId: ThreadId): Promise<void> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const identity = parseSessionIdentity(threadId, defaultProviderId);
		if (!provider.archiveChat || identity.providerId !== provider.id || this.getSession(session.sessionId) !== session) throw canceled();
		const revision = session.revision;
		const result = await provider.archiveChat(backendSession(session, defaultProviderId), identity.backendSessionId);
		if (binding !== this.attached) throw canceled();
		const current = this.getSession(session.sessionId);
		if (current?.getChat(threadId)?.isArchived.get()) return;
		if (current !== session || current.revision !== revision) {
			// A newer sibling update may have arrived before the archive response.
			await this.invalidate(session.sessionId, true);
			return;
		}
		const archived = this.project(result);
		if (archived.sessionId !== session.sessionId || !archived.getChat(threadId)?.isArchived.get()) throw canceled();
		this.commit(archived);
		this.refreshed.fire({ id: session.sessionId, session });
	}

	async restore(session: ISession, ready: () => Promise<void>): Promise<void> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const result = await provider.unarchiveSession(backendSession(session, defaultProviderId));
		await ready();
		if (binding !== this.attached) throw canceled();
		const current = this.getSession(session.sessionId);
		if (!current) throw canceled();
		if (current.isArchived.get()) this.commit(this.project(result));
	}

	async finish(session: ISession, state: 'archiving' | 'stopping', reason?: SessionArchiveReason): Promise<void> {
		const binding = this.context;
		const { provider, defaultProviderId } = binding;
		const target = backendSession(session, defaultProviderId);
		const result = state === 'archiving' ? await provider.archiveSession(target, reason) : await provider.stop(target);
		if (binding !== this.attached) throw canceled();
		if (this.getSession(session.sessionId) === session) this.commit(this.project(result));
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
		this.loading = true;
		this.reset();
		const generation = this.catalogGeneration;
		const { provider } = this.context;
		const versions = new Map(this.getSessions().map(session => [session.sessionId, session.revision]));
		const first = await (provider.listPage ? provider.listPage({ limit: 50, archived: false }) : provider.list().then(sessions => ({ sessions, nextCursor: undefined })));
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		const sessions = first.sessions.map(session => this.project(session));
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
		this.loaded = true;
		this.changes.fire({ added, changed, removed });
		this.reloaded.fire();
	}

	hasMore(archived: boolean): boolean { return this.pages[archived ? 'archived' : 'active'] !== undefined; }

	async loadMore(archived: boolean): Promise<void> {
		const generation = this.catalogGeneration;
		const key = archived ? 'archived' : 'active';
		const cursor = this.pages[key];
		const { provider } = this.context;
		if (cursor === undefined || !provider.listPage) return;
		const page = await provider.listPage({ limit: 50, archived, ...(cursor && { after: cursor }) });
		if (generation !== this.catalogGeneration || this.isDisposed) throw canceled();
		if (cursor && page.nextCursor?.sessionId === cursor.sessionId && page.nextCursor.statusChangedAtUnixMs === cursor.statusChangedAtUnixMs) {
			throw new Error('Session catalog cursor did not advance');
		}
		this.pages[key] = page.nextCursor;
		this.append(page.sessions.map(session => this.project(session)));
	}

	/** Read a batch without changing paging, navigation or the set of listed sessions. */
	async readCatalogByIds(ids: readonly SessionId[]): Promise<readonly ISession[]> {
		const generation = this.catalogGeneration;
		const sessions = await this.lookup(ids);
		if (this.isDisposed || generation !== this.catalogGeneration) throw canceled();
		return sessions;
	}

	private async lookup(ids: readonly SessionId[]): Promise<ISession[]> {
		const { provider, defaultProviderId } = this.context;
		if (provider.listByIds && ids.length > 1) {
			const result = await provider.listByIds(ids.map(id => parseSessionIdentity(id, defaultProviderId).backendSessionId));
			return result.map(session => this.project(session));
		}
		const found: ISession[] = [];
		for (const id of ids) {
			const session = await this.readCatalog(id);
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
		this.loading = false;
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
				const listed = await this.readCatalog(sessionId, current);
				if (this.isDisposed || generation !== this.catalogGeneration) return;
				if (superseded()) {
					this.pendingRefreshes.add(sessionId);
					continue;
				}
				const detailChanged = this.pendingDetailRefreshes.has(sessionId);
				if (current?.agentTree.get() && listed?.isArchived.get() !== false) await this.unsubscribe(sessionId);
				const membershipChanged = listed && current && (listed.chats.get().length !== current.chats.get().length
					|| listed.chats.get().some(chat => current.getChat(chat.threadId)?.isArchived.get() !== chat.isArchived.get()));
				const refreshed = listed && (detailChanged || membershipChanged) && current?.agentTree.get() && listed.isArchived.get() === false
					? await this.subscribe(listed)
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
				this.refreshed.fire({ id: sessionId, session: refreshed });
			}
		} catch (error) {
			if (generation === this.catalogGeneration && !this.pendingRefreshes.has(sessionId)) this.errors.fire(error);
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
			const session = await this.subscribe(current);
			if (this.isDisposed || generation !== this.catalogGeneration) return;
			const latest = this.activeSession(sessionId);
			if (!latest) {
				await this.unsubscribe(sessionId);
				return;
			}
			// A newer catalog update owns membership even if an older detail read finishes later.
			if (latest !== current || current.revision !== revision) return;
			this.commit(session);
			this.hydrated.fire(session);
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

	sendRequest(sessionId: SessionId, resource: URI, options: SessionRequestOptions): Promise<void> {
		return this.catalog.sendRequest(sessionId, resource, options);
	}
	getSessions(): ISession[] { return this.catalog.getSessions(); }
	getSession(resource: URI | SessionId): ISession | undefined { return this.catalog.getSession(resource); }
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}

function sameManagement(left: SessionManagementInfo | undefined, right: SessionManagementInfo | undefined): boolean {
	return left?.status === right?.status && left?.statusChangedAtUnixMs === right?.statusChangedAtUnixMs
		&& left?.readyResult?.turnId === right?.readyResult?.turnId && left?.readyResult?.summary === right?.readyResult?.summary
		&& left?.activity?.type === right?.activity?.type && left?.activity?.text === right?.activity?.text && left?.summary === right?.summary;
}

function sameSession(left: ISession | undefined, right: ISession | undefined): boolean {
	if (!left || !right) return left === right;
	if (right.isWorktree !== undefined && left.isWorktree !== right.isWorktree) return false;
	if (left.capabilities.get().runsWorktreeCreatedTasks !== right.capabilities.get().runsWorktreeCreatedTasks) return false;
	if (left.windowMode !== right.windowMode || artifactSource(left) !== artifactSource(right) || !structuralEquals(left.fileFolders.get(), right.fileFolders.get()) || !structuralEquals(left.privateWorkspace.get(), right.privateWorkspace.get()) || left.title.get() !== right.title.get() || left.isArchived.get() !== right.isArchived.get() || left.agentTree.get() !== right.agentTree.get() || left.chats.get().length !== right.chats.get().length) return false;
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

import '../../../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import { copyChat, createSession, copySession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { SessionsProvider } from '../../../../../workbench/contrib/sessions/common/providerSessionCatalog.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { JSDOM } from 'jsdom';
import { resolve } from 'node:path';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { SessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { SessionsManagementService } from '../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { sessionIdentity, type ISession, type IActiveSessionThread } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { REMOVE_CODE_PROJECT_COMMAND } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';

ensureNoDisposablesAreLeakedInTestSuite();
class Provider extends SessionsProvider implements ISessionsProvider {
	readonly order = 0;
	readonly label: string;
	private readonly invalidation = this._register(new Emitter<void>());
	readonly onDidChangeCatalog = this.invalidation.event;
	readonly sessionChanges = this._register(new Emitter<{ readonly sessionId: string; readonly detailChanged: boolean; }>());
	readonly onDidChangeSession = this.sessionChanges.event;
	items: ISession[] = [createSession({ sessionId: 'same', title: 'Same ID', status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: 'thread', status: 'active', origin: { type: 'root' } }], agentTree: [] })];
	readonly calls: string[] = [];
	pending: DeferredPromise<readonly ISession[]> | undefined;
	listError: Error | undefined;
	constructor(readonly id: string) { super(); this.label = id; }
	async list(): Promise<readonly ISession[]> {
		if (this.listError) throw this.listError;
		return this.pending?.p ?? this.items;
	}
	async listAgents() { return []; }
	async readCatalog(id: string) { this.calls.push(`read:${id}`); return this.items.find(session => session.sessionId === id); }
	async subscribe(session: ISession) { this.calls.push(`subscribe:${session.sessionId}`); return session; }
	async unsubscribe(id: string) { this.calls.push(`unsubscribe:${id}`); }
	currentWorkspace(): SessionWorkspaceSelection { return this.id === 'primary' ? { type: 'local', root: '/same' } : { type: 'ssh', host: 'remote', root: '/same' }; }
	async create(title: string, workspace: SessionWorkspaceSelection): Promise<IActiveSessionThread> {
		this.calls.push(`create:${workspace.type}`);
		return { session: copySession(this.items[0]!, { title }), threadId: 'thread' };
	}
	async setModel() { this.calls.push('model'); }
	async renameSession(session: ISession, title: string) { this.calls.push(`rename:${session.sessionId}`); return copySession(session, { title }); }
	async archiveSession(session: ISession) { this.calls.push(`archive:${session.sessionId}`); return copySession(session, { status: 'archived' as const }); }
	async unarchiveSession(session: ISession) { return copySession(session, { status: 'active' as const }); }
	async stop(session: ISession) { return this.archiveSession(session); }
	async deleteSession(session: ISession) { this.calls.push(`delete:${session.sessionId}`); }
	async interrupt(session: ISession, threadId: string) { this.calls.push(`interrupt:${session.sessionId}:${threadId}`); }
}

test('moving a task stays within its workspace and skips unrelated providers', async () => {
	using registry = new SessionsProvidersService();
	class MovableProvider extends Provider {
		canMoveChat(): boolean { return true; }
		async moveChat(source: string, threadId: string, target: string): Promise<void> {
			const chat = this.items.find(session => session.sessionId === source)!.chats.get().find(chat => chat.threadId === threadId)!;
			this.items = this.items.map(session => {
				if (session.sessionId === source) return copySession(session, { chats: session.chats.get().filter(candidate => candidate.threadId !== threadId) });
				if (session.sessionId === target) return copySession(session, { chats: [...session.chats.get(), chat] });
				return session;
			});
		}
	}
	using primary = new MovableProvider('primary');
	using remote = new Provider('remote');
	const source = copySession(primary.items[0]!, { sessionId: 'source', workspace: null, agentTree: undefined });
	const moving = copyChat(source.chats.get()[0]!, { threadId: 'moving' });
	primary.items = [
		copySession(source, { chats: [copyChat(source.chats.get()[0]!, { threadId: 'source' }), moving] }),
		copySession(source, { sessionId: 'destination', chats: [copyChat(source.chats.get()[0]!, { threadId: 'destination' })] }),
		copySession(source, { workspace: { authorityId: 'local', root: '/other' }, sessionId: 'chat', chats: [copyChat(moving, { threadId: 'chat' }), copyChat(moving, { threadId: 'chat-child' })] }),
	];
	using primaryRegistration = registry.registerProvider(primary);
	using remoteRegistration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	await management.initialize();
	let remoteLists = 0;
	remote.list = async () => { remoteLists++; throw new Error('Remote host unavailable'); };
	assert.deepEqual(management.getChatMoveDestinations('chat', 'chat-child'), []);
	assert.deepEqual(management.getChatMoveDestinations('source', 'source'), []);
	assert.deepEqual(management.getChatMoveDestinations('source', 'moving').map(session => session.sessionId), ['destination']);
	const original = management.getSession('source')!;
	const destination = management.getSession('destination')!;
	const movingChat = original.getChat('moving')!;
	assert.equal(primary.getSession(original.resource), original);
	assert.equal(management.getSession(original.resource), original);
	await management.moveChat('source', 'moving', 'destination');
	assert.equal(original.getChat('moving'), undefined);
	assert.notEqual(destination.getChat('moving')!.resource.toString(), movingChat.resource.toString());
	assert.equal(destination.mainChat.get()?.threadId, 'destination');
	assert.equal(remoteLists, 0);
	assert.deepEqual(management.sessions.find(session => session.sessionId === 'source')?.chats.get().map(chat => chat.threadId), ['source']);
	assert.deepEqual(management.sessions.find(session => session.sessionId === 'destination')?.chats.get().map(chat => chat.threadId), ['destination', 'moving']);
	assert.ok(management.sessions.some(session => session.providerId === remote.id));
});

test('Code project removal retries after a partial catalog and only requires the primary host', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using remote = new Provider('remote');
	using primaryRegistration = registry.registerProvider(primary);
	using remoteRegistration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	let project: Project = { id: 'project', name: 'Project', description: '', archived: false, revision: 1, materials: [], sessionIds: ['same'], createdAtMs: 1, updatedAtMs: 1, sessionCount: 1 };
	let removed = false;
	const projects = {
		read: async () => project,
		remove: async (snapshot: Project) => {
			assert.equal(snapshot.revision, project.revision);
			assert.equal(management.sessions.find(session => session.sessionId === 'same')?.isArchived.get(), true);
			removed = true;
		},
	} as unknown as IProjectService;
	using context = new ContextKeyService();
	const mode = AgentWindowModeContext.bindTo(context);
	using services = new InstantiationService(new ServiceCollection(
		[IProjectService, projects],
		[IContextKeyService, context],
		[ISessionsManagementService, management],
		[IDialogService, { confirm: async () => ({ confirmed: true }) }],
	));
	const remove = async () => services.invokeFunction(CommandsRegistry.getCommand(REMOVE_CODE_PROJECT_COMMAND)!, project.id);

	mode.set('chat');
	assert.equal(await remove(), false);
	assert.equal(removed, false);
	mode.set('code');
	primary.listError = new Error('Primary host unavailable');
	await assert.rejects(remove(), /Could not remove/);
	assert.equal(management.state, 'ready');
	assert.equal(management.primaryCatalogReady, false);
	assert.deepEqual(management.sessions.map(session => session.providerId), [remote.id]);
	assert.equal(removed, false);
	assert.equal(primary.calls.length, 0);

	primary.listError = undefined;
	remote.listError = new Error('Remote host unavailable');
	const listStarted = new DeferredPromise<void>();
	const pending = new DeferredPromise<readonly ISession[]>();
	const list = primary.list.bind(primary);
	primary.list = async () => {
		void listStarted.complete(undefined);
		return pending.p;
	};
	const staleRemoval = remove();
	await listStarted.p;
	project = { ...project, revision: project.revision + 1 };
	await pending.complete(primary.items);
	await assert.rejects(staleRemoval, /Could not remove/);
	assert.equal(removed, false);
	assert.ok(!primary.calls.some(call => call.startsWith('archive:')));
	primary.list = list;
	assert.equal(await remove(), true);
	assert.equal(management.primaryCatalogReady, true);
	assert.equal(removed, true);
	assert.deepEqual(primary.calls.filter(call => call.startsWith('archive:')), ['archive:same']);
	assert.ok(!remote.calls.some(call => call.startsWith('archive:')));
});

test('materializing a Project draft links the durable session before resolving, even after a concurrent project update', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using registration = registry.registerProvider(primary);
	let project: Project = { id: 'project', name: 'Project', description: '', archived: false, revision: 1, materials: [], sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0 };
	const linked: [number, string][] = [];
	const projects = {
		onDidChange: Event.None,
		read: async () => project,
		addSession: async (snapshot: Project, sessionId: string) => {
			linked.push([snapshot.revision, sessionId]);
			if (snapshot.revision === 1) {
				project = { ...project, revision: 2, sessionIds: ['other'], sessionCount: 1 };
				throw new Error('Concurrent project update');
			}
			project = { ...project, revision: 3, sessionIds: [...project.sessionIds, sessionId], sessionCount: 2 };
			return project;
		},
	} as unknown as IProjectService;
	using management = new SessionsManagementService(primary.id, registry, undefined, undefined, undefined, projects);
	const draft = management.createNewSession().composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, { type: 'local', root: '/project' }, { projectId: project.id });
	const [first, second] = await Promise.all([
		management.materializeUntitledSession(draft.untitledSessionId),
		management.materializeUntitledSession(draft.untitledSessionId),
	]);
	assert.deepEqual(first, second);
	assert.deepEqual(primary.calls, ['create:local']);
	assert.deepEqual(linked, [[1, first.session.sessionId], [2, first.session.sessionId]]);
	assert.deepEqual(project.sessionIds, ['other', first.session.sessionId]);
});

test('equal backend Session and Thread IDs retain separate owners for selection and mutations', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using remote = new Provider('remote');
	using primaryRegistration = registry.registerProvider(primary);
	using remoteRegistration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	await management.initialize();
	const remoteId = sessionIdentity(remote.id, 'same', primary.id);
	const remoteThread = sessionIdentity(remote.id, 'thread', primary.id);
	assert.deepEqual(management.sessions.map(session => session.sessionId), ['same', remoteId]);
	await management.openThread(remoteId, remoteThread);
	await management.renameSession(remoteId, 'Remote title');
	await management.interruptThread(remoteId, remoteThread);
	assert.equal(management.active?.session.sessionId, remoteId);
	assert.equal(management.sessions[0]!.title.get(), 'Same ID');
	assert.ok(remote.calls.includes('rename:same'));
	assert.ok(remote.calls.includes('interrupt:same:thread'));
	assert.ok(!primary.calls.some(call => call.startsWith('rename:') || call.startsWith('interrupt:')));
});

test('a remote draft retains its provider through materialization after another host is selected', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using primaryRegistration = registry.registerProvider(primary);
	using remote = new Provider('remote');
	using registration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	await management.initialize();
	const remoteDraft = management.createNewSession('Remote draft', undefined, remote.id).composer!;
	management.createNewSession('Local draft', undefined, primary.id);
	const created = await management.materializeUntitledSession(remoteDraft.untitledSessionId);
	assert.equal(created.session.sessionId, sessionIdentity(remote.id, 'same', primary.id));
	assert.deepEqual(remote.calls.filter(call => call.startsWith('create:')), ['create:ssh']);
	assert.deepEqual(primary.calls.filter(call => call.startsWith('create:')), []);
});

test('unregistering a host rejects its old identity and cannot expose an equal local Session', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using primaryRegistration = registry.registerProvider(primary);
	using remote = new Provider('remote');
	using registration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	await management.initialize();
	const remoteId = sessionIdentity(remote.id, 'same', primary.id);
	registration.dispose();
	await management.initialize();
	await assert.rejects(management.openThread(remoteId, sessionIdentity(remote.id, 'thread', primary.id)));
	assert.deepEqual(management.sessions.map(session => session.sessionId), ['same']);
	assert.ok(!primary.calls.includes(`read:${remoteId}`));
	assert.ok(!primary.calls.includes('read:same'));
});

test('a late catalog from a removed provider cannot reinsert its Sessions', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using primaryRegistration = registry.registerProvider(primary);
	using remote = new Provider('remote');
	remote.pending = new DeferredPromise<readonly ISession[]>();
	using registration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	const loading = management.initialize();
	registration.dispose();
	await remote.pending.complete(remote.items);
	await loading;
	await management.initialize();
	assert.deepEqual(management.sessions.map(session => session.sessionId), ['same']);
});

test('removing the default provider retires bare IDs and keeps the remaining provider qualified', async () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using remote = new Provider('remote');
	using primaryRegistration = registry.registerProvider(primary);
	using remoteRegistration = registry.registerProvider(remote);
	using management = new SessionsManagementService(primary.id, registry);
	await management.initialize();
	primary.pending = new DeferredPromise<readonly ISession[]>();
	const refreshing = management.refresh();
	primary.sessionChanges.fire({ sessionId: 'same', detailChanged: true });

	primaryRegistration.dispose();
	await management.initialize();
	await primary.pending.complete(primary.items);
	await refreshing;
	assert.equal(management.state, 'ready');
	const remoteId = sessionIdentity(remote.id, 'same', primary.id);
	assert.deepEqual(management.sessions.map(session => session.sessionId), [remoteId]);
	await assert.rejects(management.openThread('same', 'thread'), /unavailable: primary/);
	assert.ok(!primary.calls.includes('read:same'));
});

test('new drafts restore only a selection from their own host', () => {
	using registry = new SessionsProvidersService();
	using primary = new Provider('primary');
	using remote = new Provider('remote');
	using primaryRegistration = registry.registerProvider(primary);
	using remoteRegistration = registry.registerProvider(remote);
	const dom = new JSDOM('', { url: 'https://ash.test' });
	using browser = { [Symbol.dispose]: () => dom.window.close() };
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'recent-workspace-test' });
	const recent = new SessionsRecentWorkspacesService(storage);
	const localFolder = { type: 'local', root: URI.file(resolve('/local-folder')).fsPath } as const;
	const remoteFolder = { type: 'ssh', host: 'remote', root: '/remote-folder' } as const;
	recent.setSelected(primary.id, localFolder);
	recent.setSelected(remote.id, remoteFolder);
	using management = new SessionsManagementService(primary.id, registry, storage, undefined, undefined, undefined, undefined, recent);
	assert.deepEqual(management.createNewSession().composer!.workspace, localFolder);
	assert.deepEqual(management.createNewSession(undefined, undefined, remote.id).composer!.workspace, remoteFolder);
	assert.deepEqual(management.createNewSession(undefined, undefined, primary.id, false).composer!.workspace, primary.currentWorkspace());
	recent.setSelected(remote.id, { ...remoteFolder, host: 'another-host' });
	assert.deepEqual(management.createNewSession(undefined, undefined, remote.id).composer!.workspace, remote.currentWorkspace());
});

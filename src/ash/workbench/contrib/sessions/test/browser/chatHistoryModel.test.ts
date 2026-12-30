import { SessionsWindowChats, SessionsWindowChatsContribution } from '../../browser/views/sessionsWindowChats.js';
import type { ISessionReplacement } from '../../common/sessionsProvider.js';
import type { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { SessionsWindowScopeController } from '../../browser/views/sessionsWindowScopeController.js';
import { ISessionDraftsService, SessionDraftsService } from '../../browser/sessionDraftsService.js';
import { copyChat, createDraftSession, createSession, copySession } from '../../common/sessionModel.js';
import { ISessionsListModelService, SessionsListModelService } from '../../browser/sessionsListModelService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService, StorageScope, type IStorageValueChangeEvent } from '../../../../../platform/storage/common/storage.js';
import { URI } from '../../../../../base/common/uri.js';
import { ChatHistoryModel } from '../../browser/chatView/chatHistoryModel.js';
import { getSessionChatWindowChoices, readSessionChatResource } from '../../browser/sessionsChatWindowProvider.js';
import type { ISessionsService } from '../../browser/sessionsService.js';
import type { ISession, ISessionComposerState } from '../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionGroupsService, type ISessionGroup } from '../../browser/sessionGroupsService.js';

function fixture(drafts: readonly ISessionComposerState[] = [], view?: Pick<ISessionsService, 'editingDraftId' | 'openUntitledSession'>) {
	const resources = new DisposableStore();
	const changed = resources.add(new Emitter<void>());
	const storageChanged = resources.add(new Emitter<IStorageValueChangeEvent>());
	const groupChanged = resources.add(new Emitter<void>());
	const services = resources.add(new InstantiationService());
	let sessions: ISession[] = [createSession({
		sessionId: 'session', providerId: 'provider', title: 'Review', status: 'active', nextApprovalMode: 'manual',
		workspace: { root: '/workspace', authorityId: 'local' },
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' }, management: { status: 'working', statusChangedAtUnixMs: 0, activity: { type: 'operation', text: 'Reading files' } } },
			{ threadId: 'peer', title: 'Peer', status: 'active', updatedAt: new Date(123_000), origin: { type: 'fork', parentThreadId: 'root', parentSequence: 1 } },
		],
	})];
	const getSessions = () => sessions;
	let selected = 'root';
	let pinned = false;
	let groups: readonly ISessionGroup[] = [];
	let refreshes = 0;
	const opened: string[][] = [];
	services.registerInstance(ISessionsManagementService, {
		onDidChange: changed.event, untitledSessions: drafts, state: 'ready', error: undefined,
		get sessions() { return sessions; },
		getSessions, getSession: (id: string) => getSessions().find(session => session.sessionId === id),
		get active() { return { session: sessions[0]!, threadId: selected }; },
		selectThread: (sessionId: string, threadId: string) => { opened.push([sessionId, threadId]); selected = threadId; changed.fire(); },
		refresh: async () => { refreshes++; changed.fire(); },
	} as unknown as ISessionsManagementService);
	services.registerInstance(IStorageService, { get: (key: string) => key === 'sessions.inputDraft:ash-chat:untitled:chat' ? 'stored' : undefined, getBoolean: () => pinned, keys: () => [], remove: () => { }, onDidChangeValue: storageChanged.event } as unknown as IStorageService);
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerInstance(ISessionGroupsService, { getGroups() { return groups; }, onDidChange: groupChanged.event } as ISessionGroupsService);
	services.registerInstance(ICommandService, { _serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None, executeCommand: async () => { throw new Error('Unexpected mutation'); } });
	services.registerSingleton(ISessionDraftsService, () => services.createInstance(SessionDraftsService, view, constObservable(false)));
	const catalog = resources.add(services.createInstance(ChatHistoryModel));
	return Object.assign(resources, {
		catalog, opened, management: services.get(ISessionsManagementService),
		setSessions(value: ISession[]) { sessions = value; changed.fire(); },
		getRefreshes: () => refreshes,
		finish() { sessions = [copySession(sessions[0]!, { chats: [copyChat(sessions[0]!.chats.get()[0]!, { management: { status: 'completed', statusChangedAtUnixMs: 1 } }), sessions[0]!.chats.get()[1]!] })]; changed.fire(); },
		pin() { pinned = true; storageChanged.fire({ scope: StorageScope.PROFILE, key: 'sessions.list.pinned.session', target: undefined, external: false }); },
		group() { groups = [{ sectionId: 'team', name: 'Team', sessionIds: ['session'] }]; groupChanged.fire(); },
		archive() { sessions = [copySession(sessions[0]!, { status: 'archived' })]; changed.fire(); },
	});
}

suite('Shared Agent Sessions catalog', () => {
	test('a folder window keeps only its own workspace-less chats across list recreation', () => {
		using promoted = new Emitter<ISessionReplacement>();
		using deleted = new Emitter<string>();
		using changed = new Emitter<IStorageValueChangeEvent>();
		let raw = 'malformed';
		const storage = {
			onDidChangeValue: changed.event, get: () => raw,
			store: (key: string, value: string, scope: StorageScope) => {
				assert.equal(scope, StorageScope.WORKSPACE);
				raw = value;
				changed.fire({ key, scope, target: undefined, external: false });
			},
		} as unknown as IStorageService;
		const workspace = { getWorkspace: () => ({ folders: [{ uri: URI.file('/repo') }] }), onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None } as unknown as IWorkspaceContextService;
		const sessions = { onDidReplaceSession: promoted.event, onDidDeleteSession: deleted.event } as unknown as ISessionsManagementService;
		using contribution = new SessionsWindowChatsContribution(storage, workspace, sessions);
		const from = createDraftSession({ untitledSessionId: 'draft', title: '', workspace: { type: 'current' }, agent: undefined, model: undefined });
		const to = createSession({ sessionId: 'own', status: 'active', title: 'Own', nextApprovalMode: 'manual', chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }] });
		const chat = to.getChat('root')!;
		const list = () => new SessionsWindowScopeController(workspace, new SessionsWindowChats(storage));
		const editor = list();
		let events = 0;
		using watch = editor.onDidChange(() => events++);
		assert.equal(editor.includes(to), false);
		promoted.fire({ from, to, chat, sideThread: true });
		assert.equal(editor.includes(to), false);
		promoted.fire({ from, to, chat });
		assert.ok(editor.includes(to) && list().includes(to));
		assert.equal(editor.includes(copySession(to, { workspace: { authorityId: 'local', root: '/other' } })), false);
		deleted.fire(to.sessionId);
		assert.equal(editor.includes(to), false);
		assert.equal(events, 2);
	});

	test('window scope follows multi-root folders and keeps a standalone window independent', () => {
		const local = createSession({ sessionId: 'local', status: 'active', title: 'Local', nextApprovalMode: 'manual', workspace: { authorityId: 'local', root: '/repo' }, chats: [] });
		const remote = copySession(local, { workspace: { authorityId: 'other', root: '/repo' } });
		let paths = ['/elsewhere', '/repo/'];
		const editor = new SessionsWindowScopeController({
			onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None,
			getWorkspace: () => ({ id: 'editor', folders: paths.map((path, index) => ({ id: path, index, uri: URI.file(path), name: path })) }),
		});
		const agents = new SessionsWindowScopeController();
		editor.select(undefined);
		assert.ok(editor.fixed && editor.includes(local));
		assert.equal(editor.includes(remote), false);
		assert.ok(agents.includes(remote));
		agents.select(URI.file('/repo'));
		const bare = copySession(local, { workspace: null });
		const environments = agents.environments([local, remote, bare]);
		agents.selectEnvironment(environments.find(entry => entry.id === 'other'), [local, remote]);
		assert.equal(agents.selected, undefined);
		assert.equal(agents.includes(local), false);
		assert.ok(agents.includes(remote));
		const undo = agents.reset()!;
		agents.select('none');
		undo();
		assert.ok(agents.includes(bare));
		assert.equal(agents.includes(local), false);
		agents.select(URI.file('/repo'));
		assert.equal(agents.includes(remote), false);
		paths = [];
		assert.ok(!editor.fixed && editor.includes(remote));
		assert.equal(agents.includes(remote), false);
	});

	test('Agent Window history lists and reopens saved drafts while IDE history keeps its own composers', async () => {
		const draft: ISessionComposerState = { untitledSessionId: 'chat', mode: 'chat', title: '', workspace: { type: 'current' }, model: undefined, agent: undefined };
		const editingDraftId = observableValue<string | undefined>('editing draft', 'chat');
		const opened: string[] = [];
		using agent = fixture([draft], { editingDraftId, openUntitledSession: async id => { opened.push(id); } });
		using ide = fixture([draft]);
		const resource = ide.catalog.sessions[0]!.resource;
		assert.equal(ide.catalog.getSession(resource)?.kind, 'draft');
		assert.equal(agent.catalog.getSession(resource), undefined);
		let changes = 0;
		using listener = agent.catalog.onDidChangeSessions(() => { changes++; });
		editingDraftId.set(undefined);
		assert.equal(changes, 1);
		assert.equal(agent.catalog.getSession(resource)?.label, 'New Chat');
		const parked = agent.catalog.getSession(resource)!;
		await parked.open();
		editingDraftId.set('chat');
		await parked.open();
		assert.deepEqual(opened, ['chat']);
	});

	test('list and history borrow one Session and its exact Thread targets', () => {
		using f = fixture();
		const model = f.catalog.model;
		const first = model.sessions[0]!;
		assert.equal(model.sessions[0], first);
		assert.equal(model.getSession(first.resource), first);
		assert.equal(model.getSession(first.children![0]!.resource), first.children![0]);
		assert.equal(model, f.catalog);
		const parent = model.sessions[0]!;
		assert.equal(parent.description, 'Reading files');
		assert.deepEqual(parent.children?.map(child => child.target), [{ sessionId: 'session', threadId: 'root' }, { sessionId: 'session', threadId: 'peer' }]);
		assert.equal(model.getSession(parent.resource)?.id, parent.id);
		const peer = parent.children![1]!;
		assert.equal(f.catalog.getSession(URI.parse(peer.resource.toString()))?.updatedAt, 123_000);
		assert.equal(peer.parentSession?.resource.toString(), parent.resource.toString());
		peer.open();
		model.sessions[0]!.open({ preserveFocus: true });
		assert.deepEqual(f.opened, [['session', 'peer'], ['session', 'peer']]);
		f.finish();
		assert.equal(model.sessions[0]!.description, '/workspace');
		assert.equal(f.catalog.getSession(URI.parse('unknown:/missing')), undefined);
	});

	test('a moved root keeps its own title and selection without replacing the main conversation', async () => {
		using f = fixture();
		f.setSessions([createSession({
			sessionId: 'main', title: 'Task', status: 'active', nextApprovalMode: 'manual',
			chats: [
				{ threadId: 'another', title: 'Research', status: 'active', origin: { type: 'root' } },
				{ threadId: 'main', status: 'active', origin: { type: 'root' } },
			],
		})]);
		const item = f.catalog.sessions[0]!;
		assert.deepEqual(item.children?.map(child => child.label), ['Research', 'Task']);
		const choices = getSessionChatWindowChoices(f.management, false);
		assert.deepEqual(choices.map(choice => readSessionChatResource(choice.resource)), [{ sessionId: 'main', threadId: 'main' }]);
		assert.deepEqual(getSessionChatWindowChoices(f.management, true).map(choice => choice.description), ['Task', undefined]);
		await item.open();
		await item.children![0]!.open();
		await f.catalog.sessions[0]!.open();
		assert.deepEqual(f.opened, [['main', 'main'], ['main', 'another'], ['main', 'another']]);
	});

	test('same-title conversations expose distinct hosts and open the selected host identity', () => {
		using f = fixture();
		const remote = (host: string): ISession => createSession({
			sessionId: `${host}/session`, providerId: host, providerLabel: host, title: 'Review', status: 'active', nextApprovalMode: 'manual',
			workspace: { root: '/workspace', authorityId: host },
			chats: [{ threadId: `${host}/root`, status: 'active', origin: { type: 'root' } }],
		});
		f.setSessions([remote('Build A'), remote('Build B')]);
		const [a, b] = f.catalog.sessions;
		assert.equal(a?.label, b?.label);
		assert.equal(a?.description, 'Build A · /workspace');
		assert.equal(b?.description, 'Build B · /workspace');
		assert.equal(b?.providerLabel, 'Build B');
		f.catalog.getSession(b!.children![0]!.resource)?.open();
		assert.deepEqual(f.opened, [['Build B/session', 'Build B/root']]);
	});

	test('both consumers observe pinning, grouping, refresh and archive through the same owner', async () => {
		using f = fixture();
		let changes = 0;
		using listener = f.catalog.model.onDidChangeSessions(() => { changes++; });
		const resource = f.catalog.model.sessions[0]!.resource;
		f.pin();
		assert.equal(f.catalog.getSession(resource)?.isPinned(), true);
		f.group();
		assert.equal(f.catalog.getSession(resource)?.group?.sectionId, 'team');
		await f.catalog.model.refresh!();
		assert.equal(f.getRefreshes(), 1);
		f.archive();
		assert.equal(f.catalog.getSession(resource)?.isArchived(), true);
		assert.equal(f.catalog.getSession(resource)?.children, undefined);
		assert.equal(changes, 4);
	});
});

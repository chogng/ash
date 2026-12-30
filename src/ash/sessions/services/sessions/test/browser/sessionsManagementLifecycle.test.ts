import { sendSideChatRequest } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionHostService } from '../../../../../workbench/contrib/sessions/browser/sessionHostService.js';
import { SessionChatWindowHost, SessionEditorHost, MainWindowSessionHost } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { SessionModelSelection } from '../../../../../workbench/contrib/sessions/browser/chat/sessionModelSelection.js';
import { ChatModelSource } from '../../../../../workbench/services/sessions/common/session.js';
import { getWindowId, registerWindow } from '../../../../../base/browser/window.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { SessionArtifactType, type ISessionArtifact } from '../../../../../platform/agentHost/common/sessionArtifacts.js';
import { copyChat, copySession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { SessionsProvider } from '../../../../../workbench/contrib/sessions/common/providerSessionCatalog.js';
import { LocalChatSessionUri } from '../../../../../workbench/contrib/chat/common/model/chatUri.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { SessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { CustomViewService } from '../../../customView/browser/customViewService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { canceled, isCancellationError } from '../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestSessionsManagementService as SessionsManagementService } from './testSessionsManagementService.js';
import { ChatInteractivity, SessionStatus, type IActiveSessionThread, type ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import type { ChatAgent } from '../../../../../workbench/services/chat/common/chatService.js';

ensureNoDisposablesAreLeakedInTestSuite();

class Provider extends SessionsProvider implements ISessionsProvider {
	readonly id = 'test-provider';
	readonly label = 'Test provider';
	readonly order = 0;
	readonly onDidChangeCatalog = Event.None;
	readonly onDidChangeSession = Event.None;
	items: ISession[] = [session('first'), session('second')];
	createCount = 0;
	subscribeCount = 0;
	async list(): Promise<readonly ISession[]> { return this.items; }
	async listAgents(): ReturnType<ISessionsProvider['listAgents']> { return []; }
	async readCatalog(id: string): Promise<ISession | undefined> { return this.items.find(session => session.sessionId === id); }
	async subscribe(value: ISession): Promise<ISession> { this.subscribeCount++; return copySession(value, { agentTree: [] }); }
	async unsubscribe(): Promise<void> { }
	currentWorkspace(): SessionWorkspaceSelection { return { type: 'current' }; }
	async create(_title: string, _workspace: SessionWorkspaceSelection, _agent?: ChatAgent, _creationId?: string): Promise<IActiveSessionThread> {
		this.createCount++;
		const created = session(`created-${this.createCount}`);
		this.items.push(created);
		return { session: created, threadId: created.chats.get()[0]!.threadId };
	}
	async setModel(): Promise<void> { }
	async renameSession(value: ISession, title: string): Promise<ISession> { const renamed = copySession(value, { title }); this.items = this.items.map(item => item.sessionId === value.sessionId ? renamed : item); return renamed; }
	async deleteSession(value: ISession): Promise<void> { this.items = this.items.filter(item => item.sessionId !== value.sessionId); }

	async archiveSession(value: ISession): Promise<ISession> { return copySession(value, { status: 'archived', agentTree: undefined }); }
	async unarchiveSession(value: ISession): Promise<ISession> { return copySession(value, { status: 'active', agentTree: undefined }); }
	async stop(value: ISession): Promise<ISession> { return this.archiveSession(value); }
	async interrupt(): Promise<void> { }
}

function session(id: string): ISession {
	return createSession({ sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: `${id}-thread`, origin: { type: 'root' }, status: 'active' }] });
}

test('accepted catalog updates preserve session and chat identity and retire removed threads', async () => {
	using provider = new Provider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const model = management.getSession('first')!;
	assert.equal(management.sessions.find(entry => entry.sessionId === 'first'), model);
	assert.equal(provider.getSessions().find(entry => entry.sessionId === 'first'), model);
	assert.equal(management.getSession(model.resource), model);
	const root = model.mainChat.get()!;
	assert.deepEqual(LocalChatSessionUri.parse(root.resource), { sessionId: 'first', threadId: 'first-thread' });
	const titles: (string | undefined)[] = [];
	using listener = root.title.onDidChange(value => titles.push(value));
	const changes: number[] = [];
	using list = model.chats.onDidChange(chats => changes.push(chats.length));
	const initial = provider.items[0]!;
	provider.items[0] = copySession(initial, { title: 'New', chats: [copyChat(initial.chats.get()[0]!, { title: 'Updated' })] });
	await management.refresh();
	assert.equal(management.getSession('first'), model);
	assert.equal(model.title.get(), 'New');
	assert.equal(model.mainChat.get(), root);
	assert.deepEqual(titles, ['Updated']);
	assert.deepEqual(changes, []);
	provider.items[0] = copySession(initial, { chats: [...initial.chats.get(), { threadId: 'first', status: 'active', origin: { type: 'root' } }] });
	await management.refresh();
	assert.equal(model.mainChat.get(), model.getChat('first'));
	assert.equal(model.getChat('first-thread'), root);
	provider.items[0] = copySession(initial, { chats: [] });
	await management.refresh();
	assert.equal(model.mainChat.get(), undefined);
	assert.equal(model.getChat('first-thread'), undefined);
	assert.deepEqual(changes, [2, 0]);
	await management.deleteSession('first');
	assert.equal(management.getSession('first'), undefined);
});

test('main chat follows origin changes without replacing the ordered chat list', async () => {
	using provider = new Provider();
	const first = session('second');
	const other = session('other').chats.get()[0]!;
	provider.items[1] = copySession(first, { chats: [...first.chats.get(), other] });
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const published = management.getSession('second')!;
	const chats = published.chats.get();
	const observed: (string | undefined)[] = [];
	using listener = published.mainChat.onDidChange(chat => observed.push(chat?.threadId));
	assert.equal(published.mainChat.get(), chats[0]);
	provider.items[1] = copySession(first, {
		chats: [
			copyChat(chats[0]!, { origin: { type: 'fork', parentThreadId: other.threadId, parentSequence: 1 } }),
			other,
		]
	});
	await management.refresh();
	assert.equal(published.chats.get(), chats);
	assert.equal(published.mainChat.get(), chats[1]);
	assert.deepEqual(observed, [other.threadId]);
});

test('a workspace-only thread update reaches the same chat and respects explicit null', async () => {
	using changes = new Emitter<{ sessionId: string; detailChanged: boolean; }>();
	class UpdatingProvider extends Provider {
		override readonly onDidChangeSession = changes.event;
	}
	using provider = new UpdatingProvider();
	const workspace = { authorityId: 'local', root: '/project' };
	const initial = provider.items[1] = copySession(provider.items[1]!, { workspace });
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const chat = management.getSession('second')!.mainChat.get()!;
	assert.deepEqual(chat.workspace.get(), workspace);
	const updated = new DeferredPromise<void>();
	using listener = chat.workspace.onDidChange(() => updated.complete());
	provider.items[1] = copySession(initial, { chats: [copyChat(initial.chats.get()[0]!, { workspace: null })] });
	changes.fire({ sessionId: 'second', detailChanged: false });
	await updated.p;
	assert.equal(chat.workspace.get(), null);
	assert.equal(management.getSession('second')!.mainChat.get(), chat);
});

for (const reentrant of [false, true]) {
	test(`concurrent draft materialization shares one creation and retains success for retry (reentrant: ${reentrant})`, async () => {
		const provider = new Provider();
		using management = new SessionsManagementService(provider);
		await management.initialize();
		const draft = management.createNewSession('Send once').composer!;
		let repeated: Promise<IActiveSessionThread> | undefined;
		using listener = management.onDidChange(() => {
			if (reentrant && management.state === 'creating') repeated = management.materializeUntitledSession(draft.untitledSessionId);
		});
		const first = management.materializeUntitledSession(draft.untitledSessionId);
		const second = management.materializeUntitledSession(draft.untitledSessionId);
		const created = await first;
		assert.deepEqual(await second, created);
		if (reentrant) assert.deepEqual(await repeated, created);
		assert.deepEqual(await management.materializeUntitledSession(draft.untitledSessionId), created);
		assert.deepEqual({ count: provider.createCount, state: management.state, drafts: management.untitledSessions }, { count: 1, state: 'ready', drafts: [draft] });
	});
}

test('failed draft creation remains editable and can retry with its chosen values', async () => {
	const provider = new Provider();
	const create = provider.create.bind(provider);
	let first = true;
	provider.create = async (...args) => { if (first) { first = false; throw new Error('Preparation failed'); } return create(...args); };
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession('Retry').composer!;
	await assert.rejects(management.materializeUntitledSession(draft.untitledSessionId), /Preparation failed/);
	assert.equal(management.state, 'error');
	assert.equal(management.activeUntitledSession, draft);
	const chosen: ChatAgent = { name: 'Review', description: 'Review code', sourceId: 'workspace' };
	management.setUntitledSessionAgent(draft.untitledSessionId, chosen);
	const requests: (ChatAgent | undefined)[] = [];
	provider.create = async (...args) => { requests.push(args[2]); return create(...args); };
	await management.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual({ requests, state: management.state, error: management.error }, { requests: [chosen], state: 'ready', error: undefined });
});

test('completion of one draft leaves another pending creation in creating state', async () => {
	const provider = new Provider();
	const held = new DeferredPromise<IActiveSessionThread>();
	const create = provider.create.bind(provider);
	provider.create = (...args) => args[0] === 'Held' ? held.p : create(...args);
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const heldDraft = management.createNewSession('Held').composer!;
	const heldCreation = management.materializeUntitledSession(heldDraft.untitledSessionId);
	const fast = management.createNewSession('Fast').composer!;
	await management.materializeUntitledSession(fast.untitledSessionId);
	assert.equal(management.state, 'creating');
	const result = await create('Held', { type: 'current' });
	await held.complete(result);
	await heldCreation;
	assert.equal(management.state, 'ready');
});

test('ensureActiveThread graduates the selected draft instead of returning the previous Thread', async () => {
	const provider = new Provider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession('Selected draft').composer!;
	const active = await management.ensureActiveThread();
	assert.deepEqual({ id: active.session.sessionId, selected: management.active?.threadId, draft: management.activeUntitledSession, mapping: management.getSessionReplacement(draft.untitledSessionId) }, {
		id: 'created-1', selected: 'created-1-thread', draft: undefined, mapping: { sessionId: 'created-1', threadId: 'created-1-thread' },
	});
});

for (const later of ['thread', 'draft'] as const) {
	test(`a delayed Thread open retains a newer explicit ${later} choice`, async () => {
		const provider = new Provider();
		const subscribed = new DeferredPromise<void>();
		const held = new DeferredPromise<ISession>();
		const subscribe = provider.subscribe.bind(provider);
		provider.subscribe = async value => {
			if (value.sessionId !== 'second') return subscribe(value);
			await subscribed.complete();
			return held.p;
		};
		using management = new SessionsManagementService(provider);
		await management.initialize();
		const opening = management.openThread('second', 'second-thread');
		await subscribed.p;
		const draft = later === 'draft' ? management.createNewSession('Later').composer! : undefined;
		if (later === 'thread') management.selectThread('first', 'first-thread');
		await held.complete(copySession(provider.items[1]!, { agentTree: [] }));
		await opening;
		assert.deepEqual({ thread: management.active?.threadId, draft: management.activeUntitledSession?.untitledSessionId }, { thread: 'first-thread', draft: draft?.untitledSessionId });
	});
}

test('a delayed new Session creation does not replace a draft opened during preparation', async () => {
	const provider = new Provider();
	const held = new DeferredPromise<IActiveSessionThread>();
	provider.create = () => held.p;
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const creating = management.startNewSession();
	const draft = management.createNewSession('Later').composer!;
	const created = session('background');
	await held.complete({ session: created, threadId: created.chats.get()[0]!.threadId });
	await creating;
	assert.deepEqual({ active: management.active?.threadId, draft: management.activeUntitledSession?.untitledSessionId, ids: management.sessions.map(value => value.sessionId) }, { active: 'first-thread', draft: draft.untitledSessionId, ids: ['background', 'first', 'second'] });
});

test('releasing parked composers leaves other background drafts unselected', async () => {
	const provider = new Provider();
	provider.items = [];
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const first = management.createNewSession('', undefined, provider.id, false).composer!;
	const next = management.createNewSession('', undefined, provider.id, false).composer!;
	management.discardUntitledSession(first.untitledSessionId, { onlyIfParked: true });
	assert.equal(management.activeUntitledSession, undefined);
	management.discardUntitledSession(next.untitledSessionId, { onlyIfParked: true });
	assert.equal(management.untitledSessions.length, 0);
});

test('background graduation preserves the later draft when there was no previous durable selection', async () => {
	const provider = new Provider();
	provider.items = [];
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const first = management.createNewSession('First').composer!;
	const created = await management.materializeUntitledSession(first.untitledSessionId);
	const later = management.createNewSession('Later').composer!;
	management.promoteUntitledSession(first.untitledSessionId, created);
	assert.deepEqual({ active: management.active, draft: management.activeUntitledSession, ids: management.sessions.map(value => value.sessionId) }, { active: undefined, draft: later, ids: ['created-1'] });
});

test('disposing during draft preparation cancels completion without publishing a Session', async () => {
	const provider = new Provider();
	const held = new DeferredPromise<IActiveSessionThread>();
	const started = new DeferredPromise<void>();
	provider.create = async () => { await started.complete(); return held.p; };
	const management = new SessionsManagementService(provider);
	const draft = management.createNewSession('Closing').composer!;
	const creating = management.materializeUntitledSession(draft.untitledSessionId);
	const rejected = assert.rejects(creating, isCancellationError);
	await started.p;
	management.dispose();
	const created = session('late');
	await held.complete({ session: created, threadId: created.chats.get()[0]!.threadId });
	await rejected;
	assert.deepEqual(management.sessions, []);
});

test('cancelled preparation restores ready state and allows retry', async () => {
	const provider = new Provider();
	const create = provider.create.bind(provider);
	let first = true;
	provider.create = async (...args) => { if (first) { first = false; throw canceled(); } return create(...args); };
	using management = new SessionsManagementService(provider);
	const draft = management.createNewSession('Retry cancel').composer!;
	await assert.rejects(management.materializeUntitledSession(draft.untitledSessionId), isCancellationError);
	assert.deepEqual({ state: management.state, error: management.error, draft: management.activeUntitledSession }, { state: 'ready', error: undefined, draft });
	await management.materializeUntitledSession(draft.untitledSessionId);
	assert.equal(provider.createCount, 1);
});


test('closing a sibling while it opens preserves both visible and management selection', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		const provider = new Provider();
		const held = new DeferredPromise<ISession>();
		const subscribed = new DeferredPromise<void>();
		const subscribe = provider.subscribe.bind(provider);
		provider.subscribe = async value => {
			if (value.sessionId !== 'second') return subscribe(value);
			await subscribed.complete();
			return held.p;
		};
		using management = new SessionsManagementService(provider);
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'pending-sibling', flushInterval: 0 });
		const visible = provider.items.map(value => ({ kind: 'session', sessionId: value.sessionId, threadId: value.chats.get()[0]!.threadId }));
		storage.store('sessions.viewState', JSON.stringify({ version: 2, drafts: [], visible, active: 0 }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		using customViews = new CustomViewService(undefined, new NullLoggerService(), storage);
		using services = new InstantiationService();
		using commands = new CommandService(services);
		using view = new SessionsService(undefined, management, storage, customViews, commands);
		await view.initialize();
		const opening = view.openThread('second', 'second-thread');
		await subscribed.p;
		view.closeVisibleSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[1]!);
		await held.complete(copySession(provider.items[1]!, { agentTree: [] }));
		await opening;
		assert.equal(management.active?.threadId, 'first-thread');
		assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selection => selection.kind === 'session' ? selection.active.threadId : selection.session.untitledSessionId), ['first-thread']);
		assert.equal(view.codeHost.chat.get()?.threadId, 'first-thread');
	} finally { dom.window.close(); }
});


test('graduated draft lookup reads the canonical Session after catalog facts change', async () => {
	const provider = new Provider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession('Graduated').composer!;
	const created = await management.materializeUntitledSession(draft.untitledSessionId);
	management.promoteUntitledSession(draft.untitledSessionId, created);
	const stored = provider.items.findIndex(value => value.sessionId === created.session.sessionId);
	provider.items[stored] = copySession(created.session, { title: 'Renamed by another window', agentTree: undefined, chats: [...created.session.chats.get(), { threadId: 'peer', status: 'active', origin: { type: 'root' } }] });
	await management.openThread(created.session.sessionId, 'peer');
	const lookedUp = await management.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual({ title: lookedUp.session.title.get(), thread: lookedUp.threadId, creates: provider.createCount }, { title: 'Renamed by another window', thread: created.threadId, creates: 1 });
	assert.equal(lookedUp.session, management.sessions.find(value => value.sessionId === created.session.sessionId));
});


test('a newer notification suppresses a late response and coalesces repeated refreshes', async () => {
	using changes = new Emitter<{ sessionId: string; detailChanged: boolean; }>();
	const started = new DeferredPromise<void>();
	const gate = new DeferredPromise<void>();
	class DelayedProvider extends Provider {
		override readonly onDidChangeSession = changes.event;
		reads = 0;
		override async readCatalog(id: string): Promise<ISession | undefined> {
			const record = await super.readCatalog(id);
			if (++this.reads === 1) { started.complete(); await gate.p; }
			return record;
		}
	}
	using provider = new DelayedProvider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const model = management.getSession('second')!;
	const titles: string[] = [];
	const finished = new DeferredPromise<void>();
	using listener = model.title.onDidChange(title => {
		titles.push(title);
		if (title === 'Latest') finished.complete();
	});
	const notify = () => changes.fire({ sessionId: 'second', detailChanged: false });
	provider.items[1] = copySession(provider.items[1]!, { title: 'Stale' });
	notify();
	await started.p;
	provider.items[1] = copySession(provider.items[1]!, { title: 'Latest' });
	notify();
	notify();
	gate.complete();
	await finished.p;
	assert.deepEqual(titles, ['Latest']);
	assert.equal(provider.reads, 2);
	assert.equal(provider.getSession(model.resource), model);
});

test('rename supersedes an older read even when published model identity stays stable', async () => {
	using changes = new Emitter<{ sessionId: string; detailChanged: boolean; }>();
	const started = new DeferredPromise<void>();
	const gate = new DeferredPromise<void>();
	const retried = new DeferredPromise<void>();
	class DelayedProvider extends Provider {
		override readonly onDidChangeSession = changes.event;
		reads = 0;
		override async readCatalog(id: string): Promise<ISession | undefined> {
			const value = await super.readCatalog(id);
			if (++this.reads === 1) { started.complete(); await gate.p; }
			else retried.complete();
			return value;
		}
	}
	using provider = new DelayedProvider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const published = management.getSession('second')!;
	const titles: string[] = [];
	using listener = published.title.onDidChange(title => titles.push(title));
	changes.fire({ sessionId: 'second', detailChanged: false });
	await started.p;
	try {
		await management.renameSession('second', 'Renamed');
	} finally {
		gate.complete();
	}
	await retried.p;
	assert.equal(management.getSession('second'), published);
	assert.deepEqual(titles, ['Renamed']);
});

test('deletion retires an older catalog read without losing another Session or an unsent draft', async () => {
	using changes = new Emitter<{ sessionId: string; detailChanged: boolean; }>();
	const started = new DeferredPromise<void>();
	const gate = new DeferredPromise<void>();
	let hold = false;
	class DelayedProvider extends Provider {
		override readonly onDidChangeSession = changes.event;
		override async readCatalog(id: string): Promise<ISession | undefined> {
			const snapshot = this.items.find(session => session.sessionId === id);
			if (hold && id === 'first') { started.complete(); await gate.p; }
			return snapshot;
		}
	}
	using provider = new DelayedProvider();
	provider.items[0] = copySession(provider.items[0]!, { status: 'archived' });
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession('Keep this draft').composer!;
	hold = true;
	changes.fire({ sessionId: 'first', detailChanged: false });
	await started.p;
	await management.deleteSession('first');
	gate.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(management.sessions.map(session => session.sessionId), ['second']);
	assert.equal(management.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
});

test('a draft resolves through its own resource until promotion and emits one replacement', async () => {
	using provider = new Provider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession('Draft');
	const chat = draft.mainChat.get()!;
	assert.equal(chat.status.get(), SessionStatus.Untitled);
	assert.equal(management.getSession(draft.resource), draft);
	assert.equal(management.getSessionForChatResource(chat.resource)?.chat, chat);
	assert.ok(!management.getSessions().includes(draft));
	const replacements: ISession[] = [];
	using listener = management.onDidReplaceSession(({ from, to }) => {
		assert.equal(from, draft);
		assert.equal(to, provider.getSession(to.resource));
		replacements.push(to);
	});
	const active = await management.ensureActiveThread();
	assert.equal(replacements.length, 1);
	assert.equal(replacements[0], management.getSession(active.session.sessionId));
	assert.equal(management.getSessionForChatResource(chat.resource), undefined);
	const current = replacements[0]!.mainChat.get()!;
	assert.equal(management.getSessionForChatResource(current.resource)?.chat, current);
	assert.equal(management.getSessionForChatResource(current.resource.with({ fragment: 'invalid' })), undefined);
});

test('archive, activity and read state are independent and catalog changes carry the published models', async () => {
	using provider = new Provider();
	const initial = provider.items[1]!;
	provider.items[1] = copySession(initial, {
		status: 'archived', management: { status: 'failed', statusChangedAtUnixMs: 10 },
		chats: [copyChat(initial.mainChat.get()!, { executionStatus: 'waiting', updatedAt: new Date(10) })],
	});
	using management = new SessionsManagementService(provider);
	const added: ISession[] = [], changed: ISession[] = [], removed: ISession[] = [];
	using listener = management.onDidChangeSessions(event => {
		added.push(...event.added);
		changed.push(...event.changed);
		removed.push(...event.removed);
	});
	await management.initialize();
	const model = management.getSession('second')!;
	const chat = model.mainChat.get()!;
	assert.ok(added.includes(model));
	assert.equal(model.status.get(), SessionStatus.Error);
	assert.equal(model.isArchived.get(), true);
	assert.equal(chat.status.get(), SessionStatus.NeedsInput);
	assert.equal(chat.interactivity.get(), ChatInteractivity.ReadOnly);
	assert.equal(chat.isRead.get(), false);
	await management.renameSession('second', 'Updated');
	assert.ok(changed.includes(model));
	await management.deleteSession('second');
	assert.deepEqual(removed, [model]);
});

test('artifact listeners follow a replacement source and stop observing the retired source', async () => {
	using provider = new Provider();
	const first = observableValue<readonly ISessionArtifact[]>('first', []);
	const second = observableValue<readonly ISessionArtifact[]>('second', []);
	provider.items[1] = copySession(provider.items[1]!, { artifacts: first });
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const model = management.getSession('second')!;
	const projection = model.artifacts!;
	const observed: string[] = [];
	using listener = projection.onDidChange(entries => observed.push(...entries.map(entry => entry.id)));
	provider.items[1] = copySession(provider.items[1]!, { artifacts: second });
	await management.refresh();
	const artifact = { id: 'published', label: 'Published', type: SessionArtifactType.File, isArtifact: true };
	first.set([{ ...artifact, id: 'stale' }]);
	second.set([artifact]);
	assert.equal(model.artifacts, projection);
	assert.deepEqual(observed, ['published']);
});

test('prepared chat resources resolve before publication and retire when a retry invalidates the thread', async () => {
	using provider = new Provider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const draft = management.createNewSession().mainChat.get()!;
	const prepared = await management.materializeUntitledSession(draft.sessionId, undefined, { deferCatalog: true });
	const chat = prepared.session.getChat(prepared.threadId)!;
	assert.equal(management.getSession(prepared.session.resource), prepared.session);
	assert.equal(management.getSessionForChatResource(chat.resource)?.chat, chat);
	assert.equal(management.getSession(prepared.session.sessionId), undefined);
	management.invalidatePreparedThread(draft.sessionId, prepared);
	assert.equal(management.getSessionForChatResource(chat.resource), undefined);
	assert.equal(management.getSessionForChatResource(draft.resource)?.chat, draft);
});

test('a new chat in a session keeps its main chat and sends to the new resource', async () => {
	class MultiChatProvider extends Provider {
		override async sendRequest(id: string, resource: import('../../../../../base/common/uri.js').URI) {
			assert.equal(id, 'first');
			assert.equal(resource.toString(), this.getSession(id)?.getChat('next')?.resource.toString());
			sent++;
		}
		async createNewChat(id: string) {
			const owner = this.getSession(id)!;
			const result = createSession({
				sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual',
				chats: [{ threadId: 'next', status: 'active', origin: { type: 'root' } }]
			});
			this.items[0] = copySession(owner, { chats: [...owner.chats.get(), ...result.chats.get()] });
			return this.catalog.attachCreatedChat(owner, 'next', result);
		}
	}
	let sent = 0;
	using provider = new MultiChatProvider();
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const owner = management.getSession('first')!;
	const main = owner.mainChat.get();
	const [chat, concurrent] = await Promise.all([management.createNewChatInSession(owner), management.createNewChatInSession(owner)]);
	assert.equal(concurrent, chat);
	assert.equal(owner.mainChat.get(), main);
	assert.equal(owner.getChat('next'), chat);
	assert.equal(provider.createCount, 0);
	const stale = copySession(owner, { title: 'Earlier result' });
	await assert.rejects(management.sendRequest(stale, stale.getChat('next')!, { text: 'stale', expectedSequence: 0 }));
	const request = { sessionId: owner.sessionId, threadId: chat.threadId, text: 'hello', expectedSequence: 0 };
	await assert.rejects(sendSideChatRequest(management, request, () => { throw new Error('source changed'); }), /source changed/);
	assert.equal(sent, 0);
	await sendSideChatRequest(management, request, () => { });
	assert.equal(sent, 1);
});

test('editor hosts share a chat choice and effort without changing sibling defaults', () => {
	const inherited = { provider: 'default', model: 'standard' };
	const manual = { provider: 'other', model: 'standard' };
	const session = createSession({
		sessionId: 'owner', title: 'owner', status: 'active', nextApprovalMode: 'manual', model: inherited,
		chats: [{ threadId: 'a', status: 'active', origin: { type: 'root' } }, { threadId: 'b', status: 'active', origin: { type: 'root' } }]
	});
	const bind = (threadId: string) => {
		const host = new SessionEditorHost(() => undefined);
		host.show({ kind: 'session', active: { session, threadId } });
		return new SessionModelSelection(host);
	};
	const first = bind('a');
	const second = bind('a');
	const sibling = bind('b');
	assert.equal(session.getChat('a')!.modelSource.get(), ChatModelSource.CarriedOver);
	first.select(manual, 'high');
	assert.equal(session.getChat('a')!.modelSource.get(), ChatModelSource.Chosen);
	assert.deepEqual(second.resolve(undefined).model, manual);
	assert.equal(second.effort?.effort, 'high');
	assert.equal(sibling.effort, undefined);
	assert.deepEqual(sibling.resolve(undefined).model, inherited);
	second.select(undefined, undefined);
	assert.equal(first.resolve({ model: manual }).automatic, true);
	assert.equal(session.getChat('a')!.modelId.get(), undefined);
	assert.equal(sibling.resolve(undefined).automatic, false);
});

test('a dedicated window host overrides the grid only while registered', () => {
	const dom = new JSDOM();
	try {
		const hosts = new SessionHostService();
		const grid = new MainWindowSessionHost(constObservable(undefined));
		using main = hosts.registerHost(grid);
		const window = dom.window as unknown as Window;
		using registration = registerWindow(window);
		const id = getWindowId(window)!;
		const seen: (string | undefined)[] = [];
		using watch = autorun(reader => seen.push(hosts.getHostOfWindow(id, reader)?.id));
		const chat = new SessionChatWindowHost(id, () => undefined);
		{
			using dedicated = hosts.registerHost(chat);
			using nested = hosts.registerHost(new SessionEditorHost(() => undefined), window.document.body);
			assert.equal(hosts.getHostOfWindow(id), chat);
		}
		assert.equal(hosts.getHostOfWindow(id), grid);
		assert.deepEqual([...new Set(seen)], [grid.id, chat.id]);
		assert.equal(seen.at(-1), grid.id);
		registration.dispose();
		assert.equal(hosts.getHostOfWindow(id), undefined);
	} finally { dom.window.close(); }
});

test('focus follows the innermost mounted session host and returns to its parent on disposal', () => {
	const dom = new JSDOM('<main><div><input></div></main>');
	try {
		const document = dom.window.document;
		const hosts = new SessionHostService();
		const parent = new SessionEditorHost(() => undefined);
		const child = new SessionEditorHost(() => undefined);
		using registered = hosts.registerHost(parent, document.querySelector('main')!);
		{
			using nested = hosts.registerHost(child, document.querySelector('div')!);
			document.querySelector('input')!.focus();
			assert.equal(hosts.getFocusedHost(), child);
		}
		assert.equal(hosts.getFocusedHost(), parent);
		assert.equal(hosts.hosts.get().length, 1);
	} finally { dom.window.close(); }
});

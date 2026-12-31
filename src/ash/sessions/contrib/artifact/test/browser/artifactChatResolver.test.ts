import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { getActiveArtifactBinding, readArtifactSessionBindings, removeArtifactSessionBindings, saveArtifactSessionBinding } from '../../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionChangeEvent } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { SessionsRecencyHistory } from '../../../../../workbench/services/sessions/browser/sessionsRecencyHistory.js';
import { ASH_CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { observeArtifactChats } from '../../browser/artifactChatResolver.js';
import { artifactChatEntry } from '../../browser/artifactSessionEntry.js';

function session(sessionId: string, threads: string[] = ['root'], archived = false) {
	return createSession({
		sessionId, title: sessionId, status: archived ? 'archived' : 'active', nextApprovalMode: 'manual',
		chats: threads.map(threadId => ({ threadId, status: threadId === 'closed' ? 'archived' : 'active', origin: { type: 'root' } })),
	});
}

class ChatFixture extends Disposable {
	readonly services = this._register(new InstantiationService());
	readonly target = { kind: 'sheet' as const, resource: URI.parse('ash-artifacts:/sheet/book'), documentId: 'book' };
	readonly storage: BrowserStorageService;
	readonly recent: SessionsRecencyHistory;
	readonly catalog = new Map<string, ISession>();
	readonly changed = this._register(new Emitter<ISessionChangeEvent>());
	readonly selection = observableValue(this, { kind: 'thread' as const, sessionId: 'other', threadId: 'root' });
	readonly reads: string[] = [];
	readonly selected: string[] = [];
	revision = 0;
	read = async (id: string) => this.catalog.get(id);
	prepare: () => Promise<void> = async () => { };
	constructor() {
		super();
		const dom = new JSDOM('', { url: 'https://artifacts.test' });
		this._register(toDisposable(() => dom.window.close()));
		this.storage = this._register(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'chat', flushInterval: 0 }));
		this.recent = new SessionsRecencyHistory(this.storage);
		this.services.registerInstance(IStorageService, this.storage);
		this._register(CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => undefined));
		const fixture = this;
		this.services.registerInstance(ISessionsService, {
			chatSelection: this.selection,
			get navigationRevision() { return fixture.revision; },
			getLastViewedAt: this.recent.getLastViewedAt,
			selectChatThread: (sessionId: string, threadId: string) => {
				this.selected.push(sessionId + '/' + threadId);
				this.selection.set({ kind: 'thread', sessionId, threadId });
			},
		} as unknown as ISessionsService);
		this.services.registerInstance(ISessionsManagementService, {
			primaryCatalogReady: true, onDidChange: Event.None, onDidChangeSessions: this.changed.event,
			getSession: (id: string) => this.catalog.get(id),
			readCatalog: (id: string) => { this.reads.push(id); return this.read(id); },
			prepareThread: () => this.prepare(),
		} as unknown as ISessionsManagementService);
	}

	bind(sessionId: string, threadId = 'root') {
		return saveArtifactSessionBinding(this.storage, { ...this.target, sessionId, threadId });
	}

	open() {
		return artifactChatEntry(this.services, this.target).openDocumentConversation!(this.target.resource, new AbortController().signal);
	}
}

test('an artifact prefers its selected thread, then the most recently viewed valid thread', async () => {
	using f = new ChatFixture();
	f.catalog.set('one', session('one', ['root', 'second', 'closed']));
	f.catalog.set('two', session('two'));
	f.catalog.set('old', session('old', ['root'], true));
	await f.bind('one');
	await f.bind('two');
	await f.bind('one', 'second');
	await f.bind('one', 'closed');
	await f.bind('old');
	f.recent.markViewed({ sessionId: 'one', threadId: 'second' }, 20);
	f.recent.markViewed({ sessionId: 'one', threadId: 'closed' }, 30);
	f.recent.markViewed({ sessionId: 'old', threadId: 'root' }, 40);
	f.selection.set({ kind: 'thread', sessionId: 'two', threadId: 'root' });
	const entry = artifactChatEntry(f.services, f.target, true);
	assert.equal(await entry.prepareSession!(), ASH_CHAT_SELECTED_CONTEXT);
	assert.deepEqual(f.selected, []);
	assert.equal(getActiveArtifactBinding(f.storage, 'two', 'root')?.resource.toString(), f.target.resource.toString());
	f.selection.set({ kind: 'thread', sessionId: 'other', threadId: 'root' });
	await f.open();
	assert.deepEqual(f.selected, ['one/second']);
	assert.deepEqual(f.reads, ['two', 'old', 'one']);
	assert.equal(readArtifactSessionBindings(f.storage).length, 5);
});

test('catalog pages do not decide whether a sheet has a conversation', async () => {
	using f = new ChatFixture();
	await f.bind('unlisted');
	const checked = new DeferredPromise<ISession | undefined>();
	f.read = () => checked.p;
	const hasChat = observeArtifactChats(f.services);
	const states: boolean[] = [];
	using listener = autorun(reader => states.push(hasChat(f.target.resource, reader)));
	assert.deepEqual(f.reads, ['unlisted']);
	await checked.complete(session('unlisted', ['closed']));
	assert.equal(states.at(-1), false);
	const restored = session('unlisted');
	f.catalog.set('unlisted', restored);
	f.changed.fire({ added: [restored], changed: [], removed: [] });
	assert.equal(states.at(-1), true);
	assert.deepEqual(f.selected, []);
});

test('an unavailable provider does not hide another valid binding or silently start a new draft', async () => {
	using f = new ChatFixture();
	await f.bind('offline');
	await f.bind('valid');
	f.read = id => {
		if (id === 'offline') throw new Error('Provider offline');
		return Promise.resolve(session(id));
	};
	const hasChat = observeArtifactChats(f.services);
	const states: boolean[] = [];
	using listener = autorun(reader => states.push(hasChat(f.target.resource, reader)));
	assert.equal(states.at(-1), true);
	await f.open();
	assert.deepEqual(f.selected, ['valid/root']);
	removeArtifactSessionBindings(f.storage, 'valid');
	await assert.rejects(f.open(), /Provider offline/);
	assert.equal(readArtifactSessionBindings(f.storage).length, 1);
});

for (const change of ['navigation', 'unbind', 'rebind', 'new link'] as const) test('a pending artifact lookup stops after ' + change, async () => {
	using f = new ChatFixture();
	await f.bind('linked');
	const checked = new DeferredPromise<ISession | undefined>();
	f.read = () => checked.p;
	const open = f.open();
	if (change === 'navigation') f.revision++;
	else if (change === 'new link') await f.bind('available');
	else {
		removeArtifactSessionBindings(f.storage, 'linked');
		if (change === 'rebind') await f.bind('linked');
	}
	await checked.complete(change === 'new link' ? undefined : session('linked'));
	await assert.rejects(open, isCancellationError);
	assert.deepEqual(f.selected, []);
});

test('losing the binding during thread preparation leaves the current chat selected', async () => {
	using f = new ChatFixture();
	await f.bind('linked');
	f.catalog.set('linked', session('linked'));
	f.prepare = async () => removeArtifactSessionBindings(f.storage, 'linked');
	await assert.rejects(f.open(), isCancellationError);
	assert.deepEqual(f.selected, []);
});

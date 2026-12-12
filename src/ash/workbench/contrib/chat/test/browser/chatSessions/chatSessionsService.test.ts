import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { ChatSessionContentProvider, ChatSessionItemController } from '../../../browser/chatSessions/chatSession.js';
import { ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ContributedChatSessionUri } from '../../../common/model/chatUri.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('the registered workbench service shares one read per URI until the session is released', async () => {
	const descriptors = getSingletonServiceDescriptors().filter(([id]) => id === IChatSessionsService);
	assert.equal(descriptors.length, 1);
	assert.equal(descriptors[0][1].ctor, ChatSessionsService);
	using services = new InstantiationService(new ServiceCollection(...descriptors));
	const sessions = services.get(IChatSessionsService);
	const gate = new DeferredPromise<void>();
	const reads: AbortSignal[] = [];
	const provider = new ChatSessionContentProvider(async (id, signal) => {
		assert.equal(id, 'a/中?%#');
		reads.push(signal);
		await gate.p;
		return [];
	});
	using registration = sessions.registerChatSessionContentProvider('demo', provider);
	const resource = ContributedChatSessionUri.forSession('demo', 'a/中?%#');
	const first = new AbortController();
	const second = new AbortController();
	const cancelled = assert.rejects(sessions.getOrCreateChatSession(resource, first.signal), isCancellationError);
	const waiting = sessions.getOrCreateChatSession(URI.parse(resource.toString()), second.signal);
	first.abort();
	await cancelled;
	assert.equal(reads.length, 1);
	assert.equal(reads[0].aborted, false);
	await gate.complete();
	const session = await waiting;
	assert.equal(await sessions.getOrCreateChatSession(resource, second.signal), session);
	session.dispose();
	assert.notEqual(await sessions.getOrCreateChatSession(resource, second.signal), session);
	assert.equal(reads.length, 2);
});

test('the last cancellation aborts a pending read and a late completion cannot replace a retry', async () => {
	using sessions = new ChatSessionsService();
	const gate = new DeferredPromise<void>();
	const reads: AbortSignal[] = [];
	using registration = sessions.registerChatSessionContentProvider('demo', new ChatSessionContentProvider(async (_, signal) => {
		reads.push(signal);
		if (reads.length === 1) await gate.p;
		return [];
	}));
	const resource = ContributedChatSessionUri.forSession('demo', 's');
	const caller = new AbortController();
	const read = sessions.getOrCreateChatSession(resource, caller.signal);
	caller.abort();
	await assert.rejects(read, isCancellationError);
	assert.ok(reads[0].aborted);
	const signal = new AbortController().signal;
	const retry = await sessions.getOrCreateChatSession(resource, signal);
	await gate.complete();
	assert.equal(await sessions.getOrCreateChatSession(resource, signal), retry);
	assert.equal(reads.length, 2);
});

test('draft promotion retains the active history and a withdrawn provider cancels only its own requests', async () => {
	using sessions = new ChatSessionsService();
	const gate = new DeferredPromise<void>();
	let active: AbortSignal | undefined;
	const provider = new ChatSessionContentProvider(async () => assert.fail(), async (request, append, signal) => {
		if (request.sessionId) {
			active = signal;
			await gate.p;
		}
		append('answer');
		return 'saved';
	});
	using first = sessions.registerChatSessionContentProvider('first', provider);
	using second = sessions.registerChatSessionContentProvider('second', provider);
	const signal = new AbortController().signal;
	const draft = await sessions.getOrCreateChatSession(ContributedChatSessionUri.forDraft('first', '1'), signal);
	const other = await sessions.getOrCreateChatSession(ContributedChatSessionUri.forDraft('second', '1'), signal);
	await draft.requestHandler!({ text: 'new' });
	assert.equal(await sessions.getOrCreateChatSession(ContributedChatSessionUri.forSession('first', 'saved'), signal), draft);
	const reply = draft.requestHandler!({ text: 'continue' });
	first.dispose();
	assert.ok(active?.aborted);
	await gate.complete();
	await assert.rejects(reply, isCancellationError);
	assert.deepEqual(draft.history.map(message => message.text), ['new', 'answer']);
	await other.requestHandler!({ text: 'still active' });
	assert.equal(other.history.at(-1)?.text, 'answer');
});

test('concurrent refreshes publish only the newest catalog and duplicate controllers leave the original registered', async () => {
	using sessions = new ChatSessionsService();
	const pending = new DeferredPromise<void>();
	let calls = 0;
	const items = new ChatSessionItemController({ id: 'demo', title: 'Demo', icon: { id: 'file' } }, Event.None, async () => {
		const title = String(++calls);
		if (calls === 1) await pending.p;
		return { sessions: [{ id: '1', title }], projects: [], models: [] };
	});
	using registration = sessions.registerChatSessionItemController(items.chatSessionType, items);
	assert.throws(() => sessions.registerChatSessionItemController(items.chatSessionType, items));
	assert.deepEqual(sessions.itemControllers.get(), [items]);
	const signal = new AbortController().signal;
	const stale = items.refresh(signal);
	await items.refresh(signal);
	await pending.complete();
	await assert.rejects(stale, isCancellationError);
	assert.equal(items.items[0].label, '2');
});

test('opaque provider session IDs cannot collapse into a different resource or a draft', () => {
	for (const id of ['.', '..', '/', '%2F', 'a?b#c', 'a/b']) {
		const resource = ContributedChatSessionUri.forSession('demo', id);
		assert.equal(ContributedChatSessionUri.sessionId(URI.parse(resource.toString())), id);
	}
});

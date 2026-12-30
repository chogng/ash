import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentHostInputCompletionService } from '../../../../../../platform/agentHost/common/agentService.js';
import { TestConfigurationService } from '../../../../../services/configuration/test/common/testServices.js';
import { createDisconnectedAgentHostInputCompletionService } from '../../../../../../platform/agentHost/browser/appServerAgentService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Position } from '../../../../../../editor/common/core/position.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { ChatSessionContentProvider, ChatSessionItemController } from '../../../browser/chatSessions/chatSession.js';
import { ChatSessionsService } from '../../../browser/chatSessions/chatSessions.contribution.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ContributedChatSessionUri, LocalChatSessionUri } from '../../../common/model/chatUri.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('native completions resolve the draft provider and convert UTF-16 offsets to editor positions', async () => {
	using workspace = new TestConfigurationService();
	const uri = URI.file('/project/main.ts');
	const text = '中文\n😀 #ma';
	using sessions = new ChatSessionsService({
		_serviceBrand: undefined,
		onDidChangeConnection: Event.None,
		getAllTriggerCharacters: () => ['#', '$'],
		getTriggerCharacters: (_session, draft) => draft === 'remote' ? ['#'] : ['$'],
		complete: async (request, _signal, draft) => {
			assert.equal(draft, 'remote');
			assert.equal(request.sessionId, undefined);
			assert.equal(request.threadId, undefined);
			assert.equal(request.offset, text.length);
			return [{
				label: '#main.ts', insertText: '#main.ts ', start: text.indexOf('#'), end: text.length,
				preselect: true, value: { kind: 'resource', resource: uri, isDirectory: false }
			}];
		},
	}, workspace);
	const draft = LocalChatSessionUri.forDraft('remote');
	assert.deepEqual(await sessions.getChatInputCompletionTriggerCharacters(draft.scheme), ['#', '$']);
	assert.equal(await sessions.provideChatInputCompletions(draft, { text: '$', offset: 1 }, CancellationToken.None), undefined);
	const result = await sessions.provideChatInputCompletions(draft, { text, offset: text.length }, CancellationToken.None);
	const item = result?.items[0];
	assert.deepEqual(item?.start, new Position(2, 4));
	assert.deepEqual(item?.end, new Position(2, 7));
	assert.deepEqual(item?.attachment, { kind: 'resource', uri, displayName: '#main.ts', isDirectory: false });
});

test('content provider scheme events track capabilities and retired providers cannot answer for their replacements', async () => {
	using workspace = new TestConfigurationService();
	using sessions = new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), workspace);
	using changed = new Emitter<void>();
	const events: unknown[] = [];
	using listener = sessions.onDidChangeContentProviderSchemes(event => events.push(event));
	const gate = new DeferredPromise<void>();
	using registration = sessions.registerChatSessionContentProvider('demo', {
		onDidChangeChatInputCompletionTriggerCharacters: changed.event,
		provideChatInputCompletionTriggerCharacters: async () => ['!'],
		provideChatInputCompletions: async () => { await gate.p; return { items: [] }; },
		provideChatSessionContent: async () => assert.fail('Input completions must not load the transcript'),
	});
	assert.deepEqual(sessions.getContentProviderSchemes(), [LocalChatSessionUri.scheme, 'demo']);
	assert.deepEqual(await sessions.getChatInputCompletionTriggerCharacters('demo'), ['!']);
	changed.fire();
	const request = sessions.provideChatInputCompletions(ContributedChatSessionUri.forSession('demo', '1'), { text: '!', offset: 1 }, CancellationToken.None);
	registration.dispose();
	using replacement = sessions.registerChatSessionContentProvider('demo', new ChatSessionContentProvider(async () => []));
	changed.fire();
	await gate.complete();
	assert.equal(await request, undefined);
	assert.deepEqual(events, [
		{ added: ['demo'], removed: [] },
		{ added: [], removed: [], changed: ['demo'] },
		{ added: [], removed: ['demo'] },
		{ added: ['demo'], removed: [] },
	]);
});

test('the registered workbench service shares one read per URI until the session is released', async () => {
	const descriptors = getSingletonServiceDescriptors().filter(([id]) => id === IChatSessionsService);
	assert.equal(descriptors.length, 1);
	assert.equal(descriptors[0][1].ctor, ChatSessionsService);
	using services = new InstantiationService(new ServiceCollection(...descriptors));
	services.registerInstance(IAgentHostInputCompletionService, createDisconnectedAgentHostInputCompletionService());
	using workspace = new TestConfigurationService();
	services.registerInstance(IWorkspaceContextService, workspace);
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
	using workspace = new TestConfigurationService();
	using sessions = new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), workspace);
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
	using workspace = new TestConfigurationService();
	using sessions = new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), workspace);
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
	using workspace = new TestConfigurationService();
	using sessions = new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), workspace);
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

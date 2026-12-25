import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import type { AgentSessionChange, SessionOperationInput } from '../../../platform/agentHost/common/agent.js';
import type { IAgentSessionService } from '../../../platform/agentHost/common/agentService.js';
import type { IChatListItem } from '../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { SessionResourceProtection } from '../../../workbench/contrib/sessions/browser/chat/sessionResourceProtection.js';

const stop = { threadId: 'root', stoppedAtUnixMs: 10, usedGb: 35, installedGb: 16, lifted: false };
const session = { sessionId: 'chat' };

test('Memory approval stays in the originating conversation and replaces the stop in place', async () => {
	using changes = new Emitter<AgentSessionChange>();
	using deleted = new Emitter<string>();
	const requests: SessionOperationInput<'allowHighMemory'>[] = [];
	const result = new DeferredPromise<unknown>();
	let active = 'chat';
	using protection = new SessionResourceProtection({
		onDidChangeSession: changes.event,
		onDidDeleteSession: deleted.event,
		readCatalog: async () => ({ session }),
		allowHighMemory: (params: SessionOperationInput<'allowHighMemory'>) => {
			requests.push(params);
			return result.p;
		},
	} as unknown as IAgentSessionService, () => active, () => { });
	const items: IChatListItem[] = [1, 20].map(timestamp => ({ id: String(timestamp), type: 'userMessage', timestamp, text: 'request', transient: false }));
	const render = () => protection.withStops(items, 'chat', 'root', false);
	await protection.bind('chat');
	assert.equal(render(), items);
	changes.fire({ sessionId: 'other', agentTreeChanged: false, resourceStops: [stop] });
	assert.equal(render(), items);
	changes.fire({ sessionId: 'chat', agentTreeChanged: false, resourceStops: [stop] });
	assert.deepEqual(render().map(item => item.timestamp), [1, 10, 20]);
	assert.equal(protection.withStops(items, 'chat', 'other', false).length, 2);
	assert.equal(protection.withStops(items, 'chat', 'root', true)[1]?.memoryAction, undefined);
	const notice = render()[1]!;
	assert.match(notice.text, /35 GB.*16 GB/);
	changes.fire({ sessionId: 'chat', agentTreeChanged: false, resourceStops: [{ ...stop }] });
	active = 'other';
	await notice.memoryAction!.run();
	assert.equal(requests.length, 0);
	active = 'chat';
	const pending = notice.memoryAction!.run();
	await notice.memoryAction!.run();
	assert.equal(requests.length, 1);
	assert.equal(requests[0]?.stoppedAtUnixMs, 10);
	assert.equal(requests[0]?.threadId, 'root');
	assert.equal(requests[0]?.sessionId, 'chat');
	assert.equal(render()[1]?.memoryAction?.enabled, false);
	await result.complete({ session, resourceStops: [{ ...stop, lifted: true }] });
	await pending;
	const confirmed = render()[1]!;
	assert.equal(confirmed.id, notice.id);
	assert.equal(confirmed.memoryAction, undefined);
	assert.match(confirmed.text, /Ask Ash/);
	changes.fire({ sessionId: 'chat', agentTreeChanged: false, resourceStops: [stop] });
	assert.equal(render()[1]?.memoryAction, undefined);
	deleted.fire('chat');
	assert.equal(render(), items);
});

test('A live stop supersedes a late catalog read and failures stay inline', async () => {
	using changes = new Emitter<AgentSessionChange>();
	const read = new DeferredPromise<unknown>();
	using protection = new SessionResourceProtection({
		onDidChangeSession: changes.event, onDidDeleteSession: Event.None,
		readCatalog: () => read.p,
		allowHighMemory: async () => { throw new Error('private server error'); },
	} as unknown as IAgentSessionService, () => 'chat', () => { });
	const binding = protection.bind('chat');
	const render = () => protection.withStops([], 'chat', 'root', false);
	changes.fire({ sessionId: 'chat', agentTreeChanged: false, resourceStops: [stop] });
	await read.complete({ session, resourceStops: [] });
	await binding;
	await render()[0]!.memoryAction!.run();
	assert.match(render()[0]!.text, /Try again/);
	assert.doesNotMatch(render()[0]!.text, /private server error/);
	assert.equal(render()[0]!.memoryAction?.enabled, true);
});

test('Reopening a conversation restores host-confirmed stops without asking for approval', async () => {
	using protection = new SessionResourceProtection({
		onDidChangeSession: Event.None, onDidDeleteSession: Event.None,
		readCatalog: async () => ({ session, resourceStops: [{ ...stop, lifted: true }] }),
	} as unknown as IAgentSessionService, () => 'chat', () => { });
	await protection.bind('chat');
	const items = protection.withStops([], 'chat', 'root', false);
	assert.equal(items.length, 1);
	assert.equal(items[0]?.memoryAction, undefined);
});

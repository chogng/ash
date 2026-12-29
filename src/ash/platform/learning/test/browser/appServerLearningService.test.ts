import assert from 'node:assert/strict';
import { test } from 'mocha';
import { decodeAppServerRequestParams } from '../../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { AppServerLearningService } from '../../browser/appServerLearningService.js';

test('Learning sends scoped commands and feedback with distinct command IDs', async () => {
	const calls: { method: string; params: unknown; }[] = [];
	const service = new AppServerLearningService({
		onNotification: Event.None, onStateChange: Event.None,
		async request({ method }: { method: 'learning/write' | 'learning/feedback'; }, params: unknown) {
			calls.push({ method, params: decodeAppServerRequestParams(method, params) });
			return method === 'learning/write' ? { page: 'page', revision: 8 } : {};
		},
	} as unknown as AppServerProtocolClient);
	const space = { mode: 'code' as const, project: 'project' };
	const action = { type: 'restore' as const, id: 'page', revision: 3 };
	assert.deepEqual(await service.write(space, 7, action), { page: 'page', revision: 8 });
	await service.feedback({ sessionId: 's', threadId: 't', turnId: 'x', itemId: 'i' }, 'down');
	assert.deepEqual(calls.map(c => c.method), ['learning/write', 'learning/feedback']);
	const { commandId: write, ...command } = decodeAppServerRequestParams('learning/write', calls[0]!.params);
	const { commandId: vote, ...target } = decodeAppServerRequestParams('learning/feedback', calls[1]!.params);
	assert.deepEqual(command, { space, expectedRevision: 7, action });
	assert.deepEqual(target, { session: 's', thread: 't', turn: 'x', item: 'i', vote: 'down' });
	assert.ok(write && vote && write !== vote);
});

test('Learning refreshes on relevant changes and reconnects only while the view is subscribed', () => {
	using events = new Emitter<{ method: string; }>();
	using states = new Emitter<string>();
	const service = new AppServerLearningService({
		onNotification: events.event, onStateChange: states.event,
	} as unknown as AppServerProtocolClient);
	let updates = 0;
	const subscription = service.onDidChange(() => updates++);
	for (const method of ['learning/changed', 'project/changed', 'memory/changed', 'config/changed', 'thread/changed']) {
		events.fire({ method });
	}
	states.fire('crashed');
	assert.equal(updates, 4);
	states.fire('ready');
	assert.equal(updates, 5);
	subscription.dispose();
	events.fire({ method: 'learning/changed' });
	states.fire('ready');
	assert.equal(updates, 5);
});

test('Learning turns a stale edit into an actionable error without retrying a write', async () => {
	let calls = 0;
	const service = new AppServerLearningService({
		async request() {
			calls++;
			throw new AppServerRemoteError(-32012, 'conflict', { kind: 'CommandConflict' });
		},
	} as unknown as AppServerProtocolClient);
	await assert.rejects(service.write({ mode: 'chat', project: null }, 1, { type: 'archive', id: 'entry' }), /Refresh/);
	assert.equal(calls, 1);
});

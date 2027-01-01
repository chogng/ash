import assert from 'node:assert/strict';
import { test } from 'mocha';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import type { AppServerProtocolClient } from '../../../agentHost/common/appServerProtocolClient.js';
import { AppServerCanvasTasks, type CanvasTask } from '../../node/appServerCanvasTasks.js';

const task: CanvasTask = { sessionId: 'session', threadId: 'thread', bindingId: 'first', kind: 'design', prompt: 'Move the title' };
const second = { ...task, bindingId: 'second' };
const accepted = { type: 'turn', value: { turnId: 'current' } };
const baseline = { thread: { sequence: 2, turns: [] } };

function history(status: string, items: unknown[] = []) {
	return { thread: { sequence: 9, turns: [{ turnId: 'current', status, items }] } };
}

function fixture(...responses: (() => unknown)[]) {
	const log: Array<{ method: string; request?: { type: string; turnId?: string; expectedSequence?: number; }; }> = [];
	const client = {
		isReady: true, generation: 1,
		async request({ method }: { method: string; }, { request }: { request?: typeof log[number]['request']; }) {
			log.push({ method, request });
			const next = responses.shift();
			assert.ok(next);
			return next();
		},
	};
	return { log, client, tasks: new AppServerCanvasTasks(client as unknown as AppServerProtocolClient) };
}

test('A lost submission reply never resubmits or starts the next binding on a replacement connection', async () => {
	const { tasks, client, log } = fixture(() => baseline, () => {
		client.generation++;
		throw new Error('Reply lost');
	});
	const results = await tasks.run([task, second], new AbortController().signal);
	assert.deepEqual(results.map(r => r.status), ['unconfirmed', 'failed']);
	assert.deepEqual(log.map(item => item.method), ['session/thread/read', 'session/request']);
	assert.notEqual(results[0].commandId, results[1].commandId);
});

test('An explicit refusal is per binding and a later tool failure retains the committed result', async () => {
	const items = [{ type: 'toolResult', isError: false, output: 'saved' }, { type: 'toolResult', isError: true }];
	const { tasks } = fixture(() => baseline, () => { throw new AppServerRemoteError(-32001, 'Denied', { kind: 'PermissionRequired' }); },
		() => baseline, () => accepted, () => history('completed', items));
	const results = await tasks.run([task, second], new AbortController().signal);
	assert.deepEqual(results.map(r => [r.bindingId, r.status, r.turnId]), [['first', 'failed', undefined], ['second', 'failed', 'current']]);
	assert.deepEqual(results[1].turn?.items, items);
});

test('Cancellation interrupts only the accepted turn and skips later bindings', async () => {
	const control = new AbortController();
	const { tasks, log } = fixture(() => baseline, () => accepted, () => { control.abort(); return history('running'); },
		() => ({}), () => history('interrupted'));
	const results = await tasks.run([task, second], control.signal);
	assert.deepEqual(results.map(r => r.status), ['cancelled', 'cancelled']);
	assert.deepEqual(log[3].request, { type: 'interruptTurn', threadId: 'thread', turnId: 'current', expectedSequence: 9 });
	assert.equal(log.length, 5);
});

test('A disconnect after a save preserves the last observed turn without claiming failure or success', async () => {
	const items = [{ type: 'toolResult', isError: false, output: 'saved' }];
	const { tasks, log } = fixture(() => baseline, () => accepted, () => history('running', items), () => { throw new Error('Disconnected'); });
	const [result] = await tasks.run([task], new AbortController().signal);
	assert.equal(result.status, 'unconfirmed');
	assert.deepEqual(result.turn?.items, items);
	assert.equal(log.filter(item => item.request?.type === 'startTurn').length, 1);
});

test('A pending approval stays with the admitted turn', async () => {
	const { tasks } = fixture(() => baseline, () => accepted, () => history('waitingForApproval'));
	const [result] = await tasks.run([task], new AbortController().signal);
	assert.equal(result.status, 'waiting');
	assert.equal(result.turnId, 'current');
});

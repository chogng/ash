import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import type { AgentSession, SessionListResult } from '../../../../../platform/agentHost/common/agent.js';
import type { IAgentSessionService } from '../../../../../platform/agentHost/common/agentService.js';
import type { RemoteConnectionState } from '../../../../../platform/remote/common/remote.js';
import type { IAppServerRemoteAgentService } from '../../../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { ChatDebugSessionsSettingsModel } from '../../browser/chatDebugSessionsSettingsModel.js';

function session(sessionId: string, title: string, status: AgentSession['status'] = 'active'): AgentSession {
	return { sessionId, title, status, access: 'profile', threads: [], manager: { status: 'idle', statusChangedAtUnixMs: 1000 } };
}

function catalog(list: IAgentSessionService['list'], onDidChangeConnectionState: Event<RemoteConnectionState> = Event.None) {
	return new ChatDebugSessionsSettingsModel(async () => assert.fail('Listing conversations must not open a trace'),
		{ list } as IAgentSessionService,
		{ connectionState: 'connected', onDidChangeConnection: Event.None, onDidChangeConnectionState } as IAppServerRemoteAgentService);
}

function rows(model: ChatDebugSessionsSettingsModel) {
	const list = model.fields.find(field => field.kind === 'list');
	assert.ok(list);
	return list.rows;
}

async function run(model: ChatDebugSessionsSettingsModel, id: string) {
	const action = model.fields.find(field => field.id === id);
	assert.ok(action?.kind === 'action' && action.enabled && !action.hidden);
	await action.run();
}

test('Agent Debug Logs catalog retains earlier rows on a paging failure and deduplicates sessions on retry', async () => {
	const nextCursor = { statusChangedAtUnixMs: 1000, sessionId: 'one' };
	let attempts = 0;
	using model = catalog(async query => {
		assert.ok(query && 'limit' in query);
		if (!query.after) return { sessions: [session('one', 'First')], nextCursor };
		assert.deepEqual(query.after, nextCursor);
		if (!attempts++) throw new Error('Lost connection');
		return { sessions: [session('one', 'Renamed'), session('two', 'Earlier', 'archived')] };
	});
	model.setVisible(true);
	await new Promise<void>(resolve => Event.once(model.onDidChange)(resolve));
	await run(model, 'more');
	assert.deepEqual(rows(model).map(row => row.label), ['First']);
	assert.ok(model.fields.some(field => field.kind === 'status' && field.error && field.text));
	await run(model, 'more');
	assert.deepEqual(rows(model).map(row => [row.nodeId, row.label]), [['chatDebug.session.one', 'Renamed'], ['chatDebug.session.two', 'Earlier']]);
	assert.match(rows(model)[1].description!, /Archived/);
	assert.ok(model.fields.some(field => field.kind === 'action' && field.id === 'more' && field.hidden));
});

test('Agent Debug Logs catalog clears on disconnect and ignores late results from a previous App Server', async () => {
	using state = new Emitter<RemoteConnectionState>();
	const stale = new DeferredPromise<SessionListResult>();
	let reads = 0;
	using model = catalog(async () => ++reads === 2 ? stale.p : { sessions: [session(String(reads), 'Conversation')] }, state.event);
	model.setVisible(true);
	await new Promise<void>(resolve => Event.once(model.onDidChange)(resolve));
	assert.equal(rows(model)[0].nodeId, 'chatDebug.session.1');
	const pending = run(model, 'refresh');
	state.fire('disconnected');
	assert.deepEqual(rows(model), []);
	state.fire('connected');
	await new Promise<void>(resolve => Event.once(model.onDidChange)(resolve));
	await stale.complete({ sessions: [session('old', 'Old conversation')] });
	await pending;
	assert.deepEqual(rows(model).map(row => row.nodeId), ['chatDebug.session.3']);
});

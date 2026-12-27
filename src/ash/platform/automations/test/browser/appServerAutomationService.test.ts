import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../base/common/event.js';
import { AppServerAutomationService } from '../../browser/appServerAutomationService.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import type { AutomationRun } from '../../common/automation.js';

test('Automation run reads use the run identity independently of history', async () => {
	const requests: { method: string; params: unknown; }[] = [];
	const run: AutomationRun = {
		id: 'old-run', automationId: 'automation', revision: 1,
		definition: { title: 'Review', prompt: 'Review changes', directory: '/workspace', session: { type: 'new' }, schedule: { type: 'once', at: 1 } },
		status: 'completed', scheduledAt: 1, startedAt: 2, finishedAt: 3, sessionId: null, threadId: null, turnId: null, message: null,
	};
	using service = new AppServerAutomationService({
		onStateChange: Event.None,
		onNotification: Event.None,
		async request(definition: { method: string; }, params: unknown): Promise<unknown> {
			requests.push({ method: definition.method, params });
			return definition.method === 'automation/runs' ? { runs: [] } : run;
		},
	} as unknown as AppServerProtocolClient);
	assert.deepEqual(await service.runs(run.automationId), []);
	assert.deepEqual(await service.getRun(run.id), run);
	assert.deepEqual(requests, [
		{ method: 'automation/runs', params: { id: 'automation', limit: 50 } },
		{ method: 'automation/run/read', params: { runId: 'old-run' } },
	]);
});

test('Automation results read only the recorded Turn in a continued conversation and retain output when its ledger fails', async () => {
	const requests: { method: string; params: unknown; }[] = [];
	let ledgerUnavailable = false;
	const service = new AppServerAutomationService({
		onStateChange: Event.None,
		onNotification: Event.None,
		async request(definition: { method: string; }, params: unknown): Promise<unknown> {
			requests.push({ method: definition.method, params });
			switch (definition.method) {
				case 'session/thread/read': return {
					thread: {
						turns: [
							{ turnId: 'recorded', items: [{ type: 'agentMessage', phase: 'commentary', text: 'Working' }, { type: 'agentMessage', phase: 'final_answer', text: 'Recorded result' }] },
							{ turnId: 'later', items: [{ type: 'agentMessage', phase: 'final_answer', text: 'Unrelated later result' }] },
						]
					}
				};
				case 'turnChanges/list':
					if (ledgerUnavailable) throw new Error('Unavailable ledger');
					return { changeSets: [{ turnId: 'recorded', changeSetId: 'recorded-changes' }, { turnId: 'later', changeSetId: 'later-changes' }] };
				case 'turnChanges/read': return { files: [{ path: 'recorded.ts', kind: 'modified', additions: 4, deletions: 2 }] };
				default: throw new Error('Unexpected operation: ' + definition.method);
			}
		},
	} as unknown as AppServerProtocolClient);
	const run: AutomationRun = {
		id: 'run', automationId: 'automation', revision: 1,
		definition: { title: 'Review', prompt: 'Review changes', directory: '/workspace', session: { type: 'continue', sessionId: 'session', threadId: 'thread' }, schedule: { type: 'once', at: 1 } },
		status: 'completed', scheduledAt: 1, startedAt: 2, finishedAt: 3, sessionId: 'session', threadId: 'thread', turnId: 'recorded', message: null,
	};
	try {
		assert.deepEqual(await service.readResult(run), { output: 'Recorded result', files: [{ path: 'recorded.ts', kind: 'modified', additions: 4, deletions: 2 }] });
		assert.deepEqual(requests, [
			{ method: 'session/thread/read', params: { sessionId: 'session', threadId: 'thread' } },
			{ method: 'turnChanges/list', params: { sessionId: 'session', threadId: 'thread' } },
			{ method: 'turnChanges/read', params: { sessionId: 'session', threadId: 'thread', changeSetId: 'recorded-changes' } },
		]);
		ledgerUnavailable = true;
		assert.deepEqual(await service.readResult(run), { output: 'Recorded result', files: undefined });
		requests.length = 0;
		assert.deepEqual(await service.readResult({ ...run, turnId: null }), { output: '', files: [] });
		assert.deepEqual(requests, []);
	} finally { service.dispose(); }
});

test('Task descriptions are saved directly while reasoning effort requires host support', async () => {
	const writes: unknown[] = [];
	const client = {
		capabilities: { contracts: {} as Record<string, { version: number; }> },
		onStateChange: Event.None, onNotification: Event.None,
		async request(_method: unknown, params: { definition: unknown; }) { writes.push(params.definition); return {}; },
	};
	using service = new AppServerAutomationService(client as unknown as AppServerProtocolClient);
	const plan = {
		title: 'Review', description: 'Weekly summary', prompt: 'Review changes', directory: '/workspace', session: { type: 'new' as const },
		model: { provider: 'fixture', model: 'review' }, schedule: { type: 'once' as const, at: 1 },
	};
	await service.save('review', 0, plan, 'enabled');
	const withEffort = { ...plan, reasoningEffort: 'high' as const };
	await assert.rejects(service.save('review', 1, withEffort, 'enabled'), /Update the connected host/);
	assert.deepEqual(writes, [plan]);
	client.capabilities.contracts.automationReasoningEffort = { version: 1 };
	await service.save('review', 1, withEffort, 'enabled');
	assert.deepEqual(writes, [plan, withEffort]);
});

test('PR follow-up refuses an older backend before sending a conditional plan', async () => {
	let writes = 0;
	const client = {
		capabilities: { contracts: {} as Record<string, { version: number; }> },
		onStateChange: Event.None, onNotification: Event.None,
		async request(): Promise<unknown> { writes++; return {}; },
	};
	using service = new AppServerAutomationService(client as unknown as AppServerProtocolClient);
	const definition = {
		title: 'Follow PR', prompt: 'Fix CI', directory: '/workspace',
		session: { type: 'continue' as const, sessionId: 'session', threadId: 'thread' },
		schedule: { type: 'interval' as const, anchor: 1, minutes: 1 },
		condition: { type: 'gitHubChecks' as const, host: 'github.com', owner: 'team', repository: 'repo', number: 7, accountId: 'account', credentialRevision: '1' },
	};
	assert.equal(service.supportsPullRequestFollowUp, false);
	await assert.rejects(service.save('follow-up', 0, definition, 'enabled'), /requires a backend/);
	assert.equal(writes, 0);
	client.capabilities.contracts.automationConditions = { version: 1 };
	assert.equal(service.supportsPullRequestFollowUp, true);
	await service.save('follow-up', 0, definition, 'enabled');
	assert.equal(writes, 1);
});

test('Hosts must support schedule ranges before saving or previewing a bounded interval', async () => {
	const requests: unknown[] = [];
	const client = {
		capabilities: { contracts: {} as Record<string, { version: number; }> },
		onStateChange: Event.None, onNotification: Event.None,
		async request(_method: string, params: unknown) { requests.push(params); return {}; },
	};
	using service = new AppServerAutomationService(client as unknown as AppServerProtocolClient);
	const definition = {
		title: 'Review', prompt: 'Review changes', directory: '/workspace', session: { type: 'new' as const },
		schedule: { type: 'interval' as const, anchor: 1, minutes: 60, range: { timezone: 'UTC', startsOn: '2030-01-01', endsOn: '2030-01-07' } },
	};
	await assert.rejects(service.save('review', 0, definition, 'enabled'), /Update the connected host/);
	await assert.rejects(service.preview(definition.schedule), /Update the connected host/);
	assert.equal(requests.length, 0);
	client.capabilities.contracts.automationSchedules = { version: 1 };
	await service.save('review', 0, definition, 'enabled');
	assert.equal(requests.length, 1);
});

test('Workflow schedules require a negotiated host and read delivery receipts without a turn', async () => {
	const definitions: AutomationRun['definition'] = {
		title: 'Digest', prompt: 'Review reports', schedule: { type: 'manual' }, directory: '',
		session: { type: 'workflow', workflowId: 'release', destination: null },
	};
	const calls: unknown[] = [];
	const contracts: Record<string, { version: number; }> = { chatSchedules: { version: 1 } };
	using service = new AppServerAutomationService({
		capabilities: { contracts },
		onStateChange: Event.None, onNotification: Event.None,
		async request(_definition: unknown, params: unknown) {
			calls.push(params);
			return { automations: [], runs: [] };
		},
	} as unknown as AppServerProtocolClient);
	await service.list();
	await assert.rejects(service.save('plan', 0, definitions, 'enabled'), /scheduled delivery/);
	contracts.workflowSchedules = { version: 1 };
	await service.list();
	await service.runs('plan');
	const result = await service.readResult({
		id: 'run', automationId: 'plan', revision: 1, definition: definitions, scheduledAt: 1, startedAt: 2, finishedAt: 3,
		sessionId: 'main', threadId: 'main', turnId: null, status: 'completed', message: null,
		workflowTarget: { type: 'session', sessionId: 'main', threadId: 'main' },
	});
	assert.match(result.output, /Delivered\. Open the chat/);
	assert.deepEqual(result.files, []);
	assert.deepEqual(calls, [{ includeChat: true }, { includeChat: true, includeWorkflows: true }, { id: 'plan', limit: 50, includeWorkflows: true }]);
});

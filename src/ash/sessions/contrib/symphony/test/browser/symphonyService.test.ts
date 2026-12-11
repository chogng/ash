import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import type { ISymphonyBackend, SymphonyConversation, SymphonySnapshot } from '../../../../../platform/symphony/common/symphonyService.js';
import { SymphonyService } from '../../browser/symphonyService.js';

const conversation = (id: string): SymphonyConversation => ({
	id, workflowId: 'workflow', identifier: id, title: id, status: 'running', stage: 'inProgress',
	issueUrl: undefined, issueState: undefined, labels: [], priority: undefined, sessionId: id, threadId: id,
	tokens: 15, tokensComplete: true, durationMs: 1000, error: undefined,
});
function backend(read: () => Promise<SymphonySnapshot>, messages: ISymphonyBackend['messages']): ISymphonyBackend {
	return { onDidChange: new Emitter<void>().event, read, messages, configure: async () => ({ workflows: [], conversations: [] }), submit: async () => conversation('new'), control: async () => { }, enable: async () => { }, pull: async () => { } };
}

suite('Built-in Symphony presentation', () => {
	test('workflow selection is shared and survives refreshes after import', async () => {
		const storage = { get: () => undefined, store: () => { } } as unknown as IStorageService;
		const first = { id: 'first', path: '/one/WORKFLOW.md', builtin: false, tracker: 'local' as const, enabled: true, autoDispatch: false, pullRequested: false, error: undefined };
		const second = { ...first, id: 'second', path: '/two/WORKFLOW.md' };
		let snapshot: SymphonySnapshot = { workflows: [first], conversations: [] };
		const api = backend(async () => snapshot, async () => { throw new Error('No conversations'); });
		api.configure = async () => snapshot = { ...snapshot, workflows: [first, second] };
		using service = new SymphonyService(api, storage);
		await service.refresh();
		assert.equal(service.state.get().workflowId, undefined);
		assert.equal(await service.configure(second.path), true);
		assert.equal(service.state.get().workflowId, 'second');
		await service.refresh();
		assert.equal(service.state.get().workflowId, 'second');
		service.selectWorkflow('first');
		await service.refresh();
		assert.equal(service.state.get().workflowId, 'first');
		service.selectWorkflow(undefined);
		await service.refresh();
		assert.equal(service.state.get().workflowId, undefined);
	});

	test('a late message read cannot replace the newly selected conversation', async () => {
		const stored = new Map<string, string>();
		const storage = { get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const previous = new DeferredPromise<Awaited<ReturnType<ISymphonyBackend['messages']>>>();
		const second = new DeferredPromise<void>();
		const api = backend(async () => ({ workflows: [], conversations: [conversation('one'), conversation('two')] }), async id => {
			if (id === 'one') { return previous.p; }
			await second.complete(); return { conversation: conversation(id), description: 'Second task', messages: [{ id: 'two-message', role: 'assistant', text: 'Second' }] };
		});
		using service = new SymphonyService(api, storage);
		const refresh = service.refresh();
		await Promise.resolve();
		service.select('two');
		await previous.complete({ conversation: conversation('one'), description: 'First task', messages: [] });
		await refresh;
		await second.p;
		await service.refresh();
		assert.equal(service.state.get().selected, 'two');
		assert.equal(service.state.get().description, 'Second task');
		assert.equal(service.state.get().messages[0].text, 'Second');
	});

	test('unavailable hosts show a useful state without starting another transport', async () => {
		const stored = new Map<string, string>();
		const storage = { get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		using service = new SymphonyService(undefined, storage);
		await service.refresh();
		assert.equal(service.available, false);
		assert.match(service.state.get().error!, /App Server/u);
	});

	test('a failed command remains visible and does not erase existing totals', async () => {
		const stored = new Map<string, string>();
		const storage = { get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const api = backend(async () => ({ workflows: [], conversations: [conversation('one')] }), async () => ({ conversation: conversation('one'), description: '', messages: [] }));
		api.control = async () => { throw new Error('Could not stop'); };
		using service = new SymphonyService(api, storage);
		await service.refresh();
		await service.control('one', 'pause');
		await service.refresh();
		assert.match(service.state.get().error!, /Could not stop/u);
		assert.equal(service.state.get().conversations[0].tokens, 15);
		assert.equal(service.state.get().loading, false);
	});
});

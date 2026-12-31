import { submitTestTurn, testRequestTarget } from '../../../../test/browser/testSessionRequests.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentThreadService } from '../../../../../platform/agentHost/common/agentService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IChatService, type StartReviewOptions, type StartTurnOptions } from '../../../../../workbench/services/chat/common/chatService.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { CodeReviewService } from '../../browser/codeReviewService.js';

suite('CodeReviewService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps inline reviews on the source and forks only for separate reviews', async () => {
		const dom = new JSDOM('', { url: 'https://ash.test' });
		using browser = { [Symbol.dispose]: () => dom.window.close() };
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'code-review', flushInterval: 0 });
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		const source = { sessionId: 'session', threadId: 'source' };
		const fork = { ...source, threadId: 'review' };
		let forks = 0;
		let running = false;
		services.registerInstance(IAgentThreadService, { fork: async () => { forks++; return fork; } } as unknown as IAgentThreadService);
		const submitted: StartReviewOptions[] = [];
		services.registerInstance(IChatService, {
			readThread: async () => ({ thread: { status: 'active', sequence: 4, turns: running ? [{ status: 'running' }] : [] } }),
			startReview: async (request: StartReviewOptions) => { submitted.push(request); },
		} as unknown as IChatService);
		services.registerInstance(ISessionsManagementService, { getSessionForChatResource: testRequestTarget, sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
		using reviews = services.createInstance(CodeReviewService);

		assert.deepEqual(await reviews.runReview(source, () => true, 'inline'), source);
		assert.deepEqual(submitted[0], { ...source, expectedSequence: 4, target: { type: 'uncommittedChanges' }, isNewSession: false });
		running = true;
		await assert.rejects(reviews.runReview(source, () => true, 'inline'), /Wait for the current agent turn to finish/);
		assert.equal(forks, 0);
		assert.equal(submitted.length, 1);
		running = false;
		assert.deepEqual(await reviews.runReview(source, () => true, 'separate', 'Check input validation'), fork);
		assert.deepEqual(submitted[1]?.target, { type: 'custom', instructions: 'Check input validation' });
		assert.equal(submitted[1]?.threadId, fork.threadId);
		assert.equal(submitted[1]?.isNewSession, false);
		assert.equal(submitted[1]?.isNewChat, true);
		assert.equal(forks, 1);
	});

	test('updates only the matching selection when two review drafts end on the same line', () => {
		const dom = new JSDOM('', { url: 'https://ash.test' });
		using browser = { [Symbol.dispose]: () => dom.window.close() };
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'code-review', flushInterval: 0 });
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IAgentThreadService, {} as IAgentThreadService);
		services.registerInstance(IChatService, {} as IChatService);
		services.registerInstance(ISessionsManagementService, {} as ISessionsManagementService);
		using reviews = services.createInstance(CodeReviewService);
		const target = { sessionId: 'session', threadId: 'source' };
		const file = { key: 'source', path: 'a.ts', before: '', after: 'one\ntwo\nthree' };
		reviews.save(target, file, { side: 'modified', line: 1, endLine: 3 }, 'all');
		reviews.save(target, file, { side: 'modified', line: 2, endLine: 3 }, 'last two');
		const original = reviews.draft(target).comments;
		assert.equal(original.length, 2);
		reviews.save(target, file, { side: 'modified', line: 1, endLine: 3 }, 'updated');
		assert.deepEqual(reviews.draft(target).comments, [{ ...original[0], text: 'updated' }, original[1]]);
	});

	test('retains an older Last Turn draft until its repository identities can be resolved', async () => {
		const dom = new JSDOM('', { url: 'https://ash.test' });
		using browser = { [Symbol.dispose]: () => dom.window.close() };
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'code-review', flushInterval: 0 });
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		const target = { sessionId: 'session', threadId: 'source' };
		let forks = 0;
		services.registerInstance(IAgentThreadService, {
			async fork() {
				forks++;
				return { sessionId: target.sessionId, threadId: 'review' };
			},
		} as unknown as IAgentThreadService);
		const captures = [
			{ changeSetId: 'change-a', repositoryId: 'repository-a' },
			{ changeSetId: 'change-b', repositoryId: 'repository-b' },
		];
		const failure = new Error('Turn changes temporarily unavailable');
		let available = false;
		const submissions: StartTurnOptions[] = [];
		services.registerInstance(IChatService, {
			readThread: async () => ({ thread: { status: 'active', sequence: 1, turns: [] } }),
			async listTurnChanges() {
				if (!available) throw failure;
				return captures;
			},
			startTurn: async (request: StartTurnOptions) => { submissions.push(request); },
		} as unknown as IChatService);
		services.registerInstance(ISessionsManagementService, { getSessionForChatResource: testRequestTarget, sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
		using reviews = services.createInstance(CodeReviewService);
		const path = 'src/main.ts';
		for (const { changeSetId } of captures) {
			const resource = `ash-turn-diff:/${changeSetId}/${path}`;
			reviews.save(target, { key: `${resource}\0${resource}`, path, before: 'old', after: 'new' }, { side: 'modified', line: 1 }, 'Same feedback');
		}
		const draft = reviews.draft(target);

		await assert.rejects(reviews.send(target, () => true), failure);
		assert.deepEqual(reviews.draft(target), draft);
		assert.equal(reviews.pending(target), undefined);
		assert.equal(forks, 0);
		assert.equal(submissions.length, 0);

		available = true;
		await reviews.send(target, () => true);
		assert.equal(forks, 1);
		assert.equal(submissions.length, 1);
		assert.deepEqual(JSON.parse(submissions[0]!.contexts![0]!.content).map((comment: { repositoryId: string; path: string; }) => [comment.repositoryId, comment.path]), [
			['repository-a', path], ['repository-b', path],
		]);
		assert.deepEqual(reviews.draft(target), { files: [], comments: [] });
	});
});

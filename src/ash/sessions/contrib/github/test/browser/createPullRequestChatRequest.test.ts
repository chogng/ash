import { submitTestTurn } from '../../../../test/browser/testSessionRequests.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { test } from 'mocha';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IChatService, type StartTurnOptions, type ThreadRead } from '../../../../../workbench/services/chat/common/chatService.js';
import type { ISessionPullRequestCreation, ISessionPullRequestChatOptions } from '../../../../../workbench/contrib/sessions/common/pullRequestCreation.js';
import { CreatePullRequestChatRequest } from '../../browser/createPullRequestChatRequest.js';

const session = createSession({ sessionId: 'origin', status: 'active', nextApprovalMode: 'manual', title: 'Origin', chats: [{ threadId: 'origin-thread', status: 'active', origin: { type: 'root' } }] });
const chat = session.mainChat.get()!;
const options: ISessionPullRequestChatOptions = {
	draft: false, title: 'Reviewed title', description: 'Reviewed description', autoMergeMethod: 'SQUASH',
	expectedContext: { workingDirectory: '/origin', repository: 'github.com/team/repo', branchName: 'feature', baseBranchName: 'main' },
};

function thread(active: boolean, archived = false): ThreadRead {
	return { thread: { sessionId: 'origin', threadId: 'origin-thread', sequence: 17, status: archived ? 'archived' : 'active', turns: active ? [{ status: 'running' }] : [] } } as unknown as ThreadRead;
}

for (const active of [false, true]) test(`PR agent request ${active ? 'queues beside an active Turn' : 'starts in an idle Thread'} with the captured context`, async () => {
	using services = new InstantiationService();
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	const calls: { action: string; request: StartTurnOptions; }[] = [];
	services.registerInstance(IChatService, {
		readThread: async () => thread(active),
		startTurn: async (request: StartTurnOptions) => { calls.push({ action: 'start', request }); },
		queueTurn: async (request: StartTurnOptions) => { calls.push({ action: 'queue', request }); },
	} as unknown as IChatService);
	const actions: string[] = [];
	services.registerInstance(ISessionsManagementService, { sendRequest: submitTestTurn(services.get(IChatService), action => actions.push(action)) } as ISessionsManagementService);
	const creation = { prepareChatRequest: async (message: string) => message } as unknown as ISessionPullRequestCreation;
	await services.createInstance(CreatePullRequestChatRequest).send(session, options, creation, chat);
	assert.deepEqual(actions, ['createPullRequest']);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.action, active ? 'queue' : 'start');
	const { contexts, ...request } = calls[0]!.request;
	assert.deepEqual(JSON.parse(contexts![0]!.content), { version: 1, ...options.expectedContext, draft: false, title: options.title, description: options.description, autoMergeMethod: 'SQUASH' });
	assert.match(request.text, /record_pull_request_artifact/u);
	assert.deepEqual({ ...request, text: undefined }, { sessionId: 'origin', threadId: 'origin-thread', expectedSequence: 17, text: undefined });
	assert.match(calls[0]!.request.text, /github.com\/team\/repo.*\/origin.*feature.*main/u);
	assert.match(calls[0]!.request.text, /Use this title: Reviewed title\n\nUse this description:\nReviewed description/u);
	assert.match(calls[0]!.request.text, /SQUASH/u);
});

test('PR agent requests stop before submission for archived Threads or changed preparation context', async () => {
	using services = new InstantiationService();
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	let archived = true;
	let prepared = 0;
	services.registerInstance(IChatService, {
		readThread: async () => thread(false, archived),
		startTurn: async () => assert.fail('Invalid context reached Turn submission'),
	} as unknown as IChatService);
	services.registerInstance(ISessionsManagementService, { sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
	const creation = { prepareChatRequest: async () => { prepared++; throw new Error('Repository changed'); } } as unknown as ISessionPullRequestCreation;
	const request = services.createInstance(CreatePullRequestChatRequest);
	await assert.rejects(request.send(session, options, creation, chat), /archived/u);
	assert.equal(prepared, 0);
	archived = false;
	await assert.rejects(request.send(session, options, creation, chat), /Repository changed/u);
	assert.equal(prepared, 1);
});

test('a lost agent submission reply is explicitly uncertain and is never replayed', async () => {
	using services = new InstantiationService();
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	let submissions = 0;
	services.registerInstance(IChatService, {
		readThread: async () => thread(false),
		startTurn: async () => { submissions++; throw new Error('Lost connection after sending'); },
	} as unknown as IChatService);
	services.registerInstance(ISessionsManagementService, { sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
	const creation = { prepareChatRequest: async (message: string) => message } as unknown as ISessionPullRequestCreation;
	await assert.rejects(services.createInstance(CreatePullRequestChatRequest).send(session, options, creation, chat), error => {
		assert.equal(CreatePullRequestChatRequest.isSubmissionUncertain(error), true);
		assert.match(String(error), /Check the initiating session/u);
		return true;
	});
	assert.equal(submissions, 1);
});

for (const active of [false, true]) test(`Agent Merge binds the form to the exact ${active ? 'queued' : 'immediate'} command`, async () => {
	using services = new InstantiationService();
	using configuration = new TestConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	let consent: string | undefined;
	let submission: StartTurnOptions | undefined;
	services.registerInstance(IChatService, {
		readThread: async () => thread(active),
		[active ? 'queueTurn' : 'startTurn']: async (request: StartTurnOptions) => { submission = request; },
	} as unknown as IChatService);
	services.registerInstance(ISessionsManagementService, { sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
	const creation: ISessionPullRequestCreation = {
		prepare: () => assert.fail(), create: () => assert.fail(),
		prepareChatRequest: async (text, parameters, command) => { consent = command; assert.equal(parameters.agentMerge, 'never'); return text; },
	};
	await services.createInstance(CreatePullRequestChatRequest).send(session, { ...options, autoMergeMethod: undefined, agentMerge: 'never' }, creation, chat);
	assert.ok(consent);
	assert.equal(submission?.commandId, consent);
	assert.equal(JSON.parse(submission.contexts![0]!.content).agentMerge, 'never');
	assert.match(submission.text, /Do not merge/u);
});

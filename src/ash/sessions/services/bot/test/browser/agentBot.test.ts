import assert from 'node:assert/strict';
import { test } from 'mocha';
import { agentBotMessage, resolveAgentBotMention, submitAgentBotRequest } from '../../browser/agentBotRequest.js';
import { BotAgentRole, chatAgentForRole, getBotRoleMetadata, isReservedAgentBotHandle, qualifiedAgentBotHandle, type RoleBot } from '../../common/agentBot.js';
import type { ISessionsManagementService } from '../../../sessions/common/sessionsManagement.js';
import type { IChatService, StartTurnOptions, Thread } from '../../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../../workbench/services/sessions/common/session.js';

const reviewer: RoleBot = { kind: 'role', role: BotAgentRole.Reviewer, launch: 'host', description: 'Review changes' };
const user: RoleBot = { kind: 'role', role: { type: 'exact', name: 'lint', source: { type: 'user' } }, launch: 'any', description: 'Lint changes' };
const workspace: RoleBot = { ...user, role: { ...user.role, source: { type: 'directory', id: 'workspace' } } };

test('targets the Reviewer role without a Project or a Team member', async () => {
	const listBots = async () => [reviewer];
	assert.deepEqual(await resolveAgentBotMention('@reviewer Check changes', false, listBots), { bot: reviewer, message: 'Check changes' });
	assert.equal(await resolveAgentBotMention('@CodeReview Check changes', false, listBots), undefined);
	assert.equal(getBotRoleMetadata(BotAgentRole.Reviewer).handle, 'Reviewer');
	assert.equal(isReservedAgentBotHandle('reviewer'), true);
	assert.deepEqual(getBotRoleMetadata({ type: 'default' }), { handle: 'Ash' });
	assert.equal(isReservedAgentBotHandle('codereview'), false);
});

test('requires an explicit Agent source when role names collide', async () => {
	const listBots = async () => [user, workspace];
	await assert.rejects(resolveAgentBotMention('@lint Fix this', false, listBots)!, /Several Agents use this name/);
	for (const bot of [user, workspace]) {
		assert.deepEqual(await resolveAgentBotMention(`@${qualifiedAgentBotHandle(bot)} Fix this`, false, listBots), { bot, message: 'Fix this' });
	}
	assert.deepEqual(chatAgentForRole(user.role, user.description), { name: 'lint', userDefined: true, description: 'Lint changes' });
	assert.deepEqual(chatAgentForRole(workspace.role, workspace.description), { name: 'lint', sourceId: 'workspace', description: 'Lint changes' });
});

test('passes the addressed role to the existing Chat, or dispatches its host capability', async () => {
	const source = { session: { sessionId: 'source' }, threadId: 'source-thread' } as IActiveSessionThread;
	const thread = { sessionId: 'source', threadId: 'source-thread', sequence: 1, turns: [] } as unknown as Thread;
	const calls: unknown[] = [];
	const turns: StartTurnOptions[] = [];
	const chat = {
		readThread: async () => ({ thread: { ...thread, threadId: 'role-thread', sequence: 2 } }),
		startTurn: async (request: StartTurnOptions) => { turns.push(request); },
	} as unknown as IChatService;
	const sessions = {
		getAgentBotRequestHandler: (role: RoleBot['role']) => role === reviewer.role ? {
			submit: async (thread: Thread, request: { text: string; }) => { calls.push([thread.threadId, request.text]); },
		} : undefined,
		startAgentBotConversation: async (_source: IActiveSessionThread, bot: RoleBot) => {
			calls.push(bot.role);
			return { session: { sessionId: 'role' }, threadId: 'role-thread' };
		},
	} as unknown as ISessionsManagementService;
	const submission: StartTurnOptions = {
		sessionId: 'source', threadId: 'source-thread', expectedSequence: 1, commandId: 'message', text: '@lint Inspect src',
		model: { provider: 'fixture', model: 'source-model' }, approvalMode: 'bypassPermissions',
		contexts: [{ name: 'src', content: 'file', reference: { start: 14, end: 17 } }],
	};
	const request = { source, thread, message: 'Inspect src', submission, requireCurrent() { } };
	await submitAgentBotRequest(sessions, chat, { ...request, bot: user });
	await submitAgentBotRequest(sessions, chat, { ...request, bot: reviewer });
	assert.deepEqual(calls, [user.role, ['source-thread', 'Inspect src']]);
	assert.deepEqual(turns, [{
		...submission, ...agentBotMessage(submission, request.message), sessionId: 'role', threadId: 'role-thread', source: undefined,
		expectedSequence: 2, isNewSession: true, commandInterpretation: 'literal', model: undefined, modelRouting: undefined,
		approvalMode: undefined, reasoningEffort: undefined,
	}]);
	assert.deepEqual(turns[0]?.contexts?.[0]?.reference, { start: 8, end: 11 });
});

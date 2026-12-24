import assert from 'node:assert/strict';
import { test } from 'mocha';
import { agentDelegationContext, resolveAgentBotMention } from '../../../../../workbench/contrib/sessions/browser/agentBotRequest.js';
import { BotAgentRole, chatAgentForRole, getBotRoleMetadata, isReservedAgentBotHandle, qualifiedAgentBotHandle, type RoleBot } from '../../../../../workbench/contrib/sessions/common/agentBot.js';

const reviewer: RoleBot = { kind: 'role', role: BotAgentRole.Reviewer, description: 'Review changes' };
const user: RoleBot = { kind: 'role', role: { type: 'exact', name: 'lint', source: { type: 'user' } }, description: 'Lint changes' };
const workspace: RoleBot = { ...user, role: { ...user.role, source: { type: 'directory', id: 'workspace' } } };

test('targets the Reviewer role without a Project or a Team member', async () => {
	const listBots = async () => [reviewer];
	assert.deepEqual(await resolveAgentBotMention('@reviewer Check changes', false, listBots), reviewer);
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
		assert.deepEqual(await resolveAgentBotMention(`@${qualifiedAgentBotHandle(bot)} Fix this`, false, listBots), bot);
	}
	assert.deepEqual(chatAgentForRole(user.role, user.description), { name: 'lint', userDefined: true, description: 'Lint changes' });
	assert.deepEqual(chatAgentForRole(workspace.role, workspace.description), { name: 'lint', sourceId: 'workspace', description: 'Lint changes' });
});

test('delegation context carries the exact role or project member selected by the user', () => {
	assert.ok(agentDelegationContext(user).content.includes(JSON.stringify({ agent: user.role })));
	const member = { agentId: 'member', name: 'Engineer', responsibility: 'Check style', role: workspace.role };
	const context = agentDelegationContext({ kind: 'member', projectId: 'project', projectName: 'Example', member });
	assert.ok(context.content.includes(JSON.stringify({ member_id: 'member' })));
});

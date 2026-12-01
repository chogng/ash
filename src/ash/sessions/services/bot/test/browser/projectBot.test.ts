import assert from 'node:assert/strict';
import { test } from 'mocha';
import { resolveProjectBotMention } from '../../browser/projectBotRequest.js';
import { getProjectBotMetadata, isReservedProjectBotHandle, type ProjectBot } from '../../common/projectBot.js';

test('resolves a registered project review action without a Team member', async () => {
	const bot: ProjectBot = {
		projectId: 'existing/project',
		projectName: 'Existing Project',
		kind: 'action', id: 'codeReview', handle: 'CodeReview',
	};
	const listBots = async () => [bot];
	assert.deepEqual(await resolveProjectBotMention('@codereview Check changes', false, listBots), { bot, message: 'Check changes' });
	assert.deepEqual(await resolveProjectBotMention('@CodeReview:existing%2Fproject Check changes', false, listBots), { bot, message: 'Check changes' });
});

test('project Bot metadata keeps the display handle and registered action for Advisor', () => {
	const advisor = getProjectBotMetadata({ type: 'exact', name: 'advisor', source: { type: 'builtIn' } });
	assert.equal(advisor.handle, 'Advisor');
	assert.equal(advisor.handler, 'advisor');

	const issue = getProjectBotMetadata({ type: 'exact', name: 'issue', source: { type: 'builtIn' } });
	assert.equal(issue.handle, 'Issue');
	assert.equal(issue.handler, undefined);

	assert.deepEqual(getProjectBotMetadata({ type: 'default' }), { handle: 'Ash' });
	assert.deepEqual(getProjectBotMetadata({ type: 'exact', name: 'reviewer', source: { type: 'user' } }), { handle: 'reviewer' });
	assert.equal(isReservedProjectBotHandle('codereview'), true);
	assert.equal(isReservedProjectBotHandle('reviewer'), false);
});

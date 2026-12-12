import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test as base } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

const reviewLine = 160;
const reviewedText = 'const reviewedAnswer = 43;';
const reviewFile = ['const answer = 42;',
	...Array.from({ length: reviewLine - 2 }, (_, index) => `// Review fixture line ${index + 2}`), reviewedText,
	...Array.from({ length: 40 }, (_, index) => `// Review fixture line ${reviewLine + index + 1}`), ''].join('\n');
const reviewPatch = ['*** Begin Patch', '*** Add File: review.ts',
	...reviewFile.trimEnd().split('\n').map(line => `+${line}`), '*** End Patch'].join('\n');

interface FixtureMessage {
	readonly role: string;
	readonly content: unknown;
	readonly tool_call_id?: string;
}

function delegationReply(messages: readonly FixtureMessage[]) {
	const marker = 'agentMention';
	const content = ({ content }: FixtureMessage): string => typeof content === 'string' ? content
		: Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : JSON.stringify(content) ?? '';
	const index = messages.findLastIndex(message => message.role === 'user' && content(message).includes(marker));
	if (index < 0) return undefined;
	const after = messages.slice(index + 1);
	if (after.some(message => message.role === 'assistant' && content(message)?.includes('Parent received the delegated result'))) return undefined;
	const text = content(messages[index]!);
	const attachment = text.split('\n').find(line => line.includes(marker) && line.startsWith('{'))!;
	const { target } = JSON.parse(JSON.parse(attachment).content) as {
		target: { agent?: { name: string; }; project_id?: string; member_id?: string; };
	};
	const name = target.agent?.name ?? target.member_id!;
	const call = (id: string, tool: string, args: unknown) => ({
		tool_calls: [
			{ index: 0, id, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } },
		]
	});
	const spawn = after.find(message => message.role === 'tool' && message.tool_call_id === 'delegate-' + index);
	if (!spawn) return call('delegate-' + index, 'spawn_agent', {
		...target, agent: target.agent ?? { type: 'default' },
		task: 'Return the role-specific fixture result for ' + name, name, context: null, team_run_id: null
	});
	const id = /"delegation_id"\s*:\s*"([^"]+)"/u.exec(content(spawn))?.[1];
	if (!id) return { content: 'Spawn failed: ' + content(spawn) };
	const join = after.find(message => message.role === 'tool' && message.tool_call_id === 'join-' + index);
	if (!join) return call('join-' + index, 'wait_agent', { delegation_id: id, delegation_ids: null, policy: 'all', quorum: null, timeout_ms: 30000 });
	return { content: 'Parent received the delegated result for ' + name + ': ' + content(join) };
}

const test = base.extend<{ reviewModelUrl: string; }>({
	reviewModelUrl: async ({ }, use) => {
		let applied = false;
		const server = createServer(async (request, response) => {
			if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
				response.writeHead(404).end();
				return;
			}
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const body = Buffer.concat(chunks).toString('utf8');
			const { messages } = JSON.parse(body) as { messages: FixtureMessage[]; };
			// The provider can append other user-role messages after the fixture prompt.
			const hasPrompt = (phrase: string): boolean => messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(phrase));
			const followUpPrompt = messages.findLast(message => message.role === 'user' && typeof message.content !== 'undefined'
				&& /Verify isolated main|Use the referenced reply|Continue the inline topic|Explain the inline marker|Explore a separate topic/u.test(JSON.stringify(message.content)));
			const followUp = JSON.stringify(followUpPrompt?.content ?? '');
			const followUpAnswer = followUp.includes('Verify isolated main')
				? hasPrompt('Explain the inline marker') ? 'The inline question leaked.' : 'The main context is isolated.'
				: followUp.includes('Use the referenced reply')
					? body.includes('Inline follow-up retained its question.') ? 'The main context received the explicit reference.' : 'The reference was missing.'
					: followUp.includes('Continue the inline topic')
						? hasPrompt('Explain the inline marker') ? 'Inline follow-up retained its question.' : 'The previous question was missing.'
						: followUp.includes('Explain the inline marker') ? 'The inline marker is local.' : followUp.includes('Explore a separate topic') ? 'A separate reply.' : undefined;
			const applyPatch = !applied && hasPrompt('Source-only prompt');
			const review = messages.some(message => message.role === 'system' && JSON.stringify(message.content).includes('You are an independent code reviewer.'));
			const githubWorkflow = JSON.stringify('<skill-instructions source="builtin:skill-source:ash-release" name="github-workflow"').slice(1, -1);
			const issueAnswer = hasPrompt('Prove issue routing') && body.includes('Issue coordinator') && body.includes(githubWorkflow) ? 'Issue coordinator received the GitHub workflow.' : undefined;
			const answer = followUpAnswer ?? issueAnswer ?? (hasPrompt('Check concurrent edits') || review ? JSON.stringify({
				findings: [], overall_correctness: 'patch is correct',
				overall_explanation: 'Independent review completed.', overall_confidence_score: 1,
			}) : hasPrompt('Use the personal role instructions') && body.includes('Revised helper fixture instructions')
				? 'Personal helper used its updated instructions.'
				: body.includes('Use the personal role instructions') && body.includes('Personal helper fixture instructions')
					? 'Personal helper followed its instructions.'
					: body.includes('Check the migration plan') ? 'Advisor recommends checking saved drafts.'
						: hasPrompt('Prove project mention') ? 'Ash received the project mention.'
							: hasPrompt('Prove project default') && body.includes('Project fixture role instructions') ? 'Project default received the task.'
								: hasPrompt('Prove workspace routing') && body.includes('Fixture role instructions') ? 'Workspace role received the task.'
									: hasPrompt('Explain the next step') ? 'Follow-up from Code Review'
										: hasPrompt('Check the order') ? 'Review reply from Code Review' : 'Source-only answer');
			const delegated = delegationReply(messages);
			const delta = delegated ?? (applyPatch ? {
				tool_calls: [{
					index: 0, id: 'fixture-write', type: 'function', function: { name: 'apply_patch', arguments: JSON.stringify({ patch: reviewPatch }) },
				}]
			} : { content: hasPrompt('Return the role-specific fixture result') ? 'Child completed its assigned task.' : answer });
			applied ||= applyPatch;
			const packet = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.end(packet({ id: 'review-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })
				+ packet({ id: 'review-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }] }) + 'data: [DONE]\n\n');
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Expected review fixture address');
		try { await use(`http://127.0.0.1:${address.port}/v1`); }
		finally {
			server.closeAllConnections();
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
	},
	backendConfiguration: async ({ reviewModelUrl }, use) => {
		await use(`schemaVersion = 10
[agent.model]
provider = "custom-bots-fixture"
model = "gpt-6.1-sol"
[connections.custom-bots-fixture]
provider = "custom-bots-fixture"
connection = "custom-bots-fixture"
baseUrl = ${JSON.stringify(reviewModelUrl)}
[connections.custom-bots-fixture.custom]
protocol = "chatCompletions"
name = "Code Review fixture"
contextWindow = 272000
order = 0
model = "gpt-6.1-sol"
`);
	},
});
// Every line in the fixture is added. Keep the desktop scenario focused on range navigation.
test.use({ gitRepository: true, electronUserSettings: { 'diffEditor.hideUnchangedRegions.enabled': false } });

test.describe('Localized Bots', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('Search finds an existing personal Bot from Chat', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			await client.request(APP_SERVER_METHODS['agent/roles/createUser'], {
				name: 'release-helper', description: 'Coordinates the rollout', prompt: 'Check release notes.',
			});
			const code = page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true });
			await expect(code).toHaveAttribute('aria-pressed', 'false');
			await page.locator('[data-action-id="sessions.search"] button').press('Enter');
			const search = page.getByRole('dialog', { name: '搜索', exact: true });
			const tab = search.getByRole('tab', { name: '机器人', exact: true });
			await tab.press('Enter');
			await expect(tab).toHaveAttribute('aria-selected', 'true');
			await expect(search.getByRole('option', { name: '审查员', exact: true })).toBeVisible();
			await expect(search.getByRole('option', { name: /^release-helper/ })).toBeVisible();
			const input = search.getByRole('combobox');
			await input.fill('rollout');
			await expect(search.getByRole('option')).toHaveCount(1);
			await expect(search.getByRole('option')).toHaveAccessibleName('release-helper, Coordinates the rollout');
			await testInfo.attach('bots-search-zh-CN', { body: await search.screenshot(), contentType: 'image/png' });
			await input.press('Enter');
			await expect(search).toBeHidden();
			await expect(page.locator('.ash-bots-page')).toHaveAccessibleName('release-helper');
		} finally { await close(); }
	});

	test('Every Bot page has a composer before the first message', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'custom-bots-fixture', apiKey: 'isolated-bots-fixture-key' });
			await client.request(APP_SERVER_METHODS['agent/roles/createUser'], {
				name: 'draft-helper', description: 'Personal helper', prompt: 'Personal helper fixture instructions.',
			});
			await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
			const tree = page.locator('.ash-bots-sidebar').getByRole('tree');
			const bots = page.locator('.ash-bots-page');
			const input = new Editor(bots.locator('.ash-chat-input-part'));
			const open = async (name: string) => {
				await tree.getByText(name, { exact: true }).click();
				await expect(bots).toHaveAccessibleName(name);
				await expect(input.input).toBeVisible();
				await expect(bots.locator('.ash-chat-input-footer')).toHaveCount(0);
			};
			const originalSessions = (await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.map(session => session.sessionId);
			for (const name of ['审查员', '议题', '工作区机器人', '顾问']) await open(name);
			await input.waitForEditorFocus();
			await input.waitForTypeInEditor('Advisor draft');
			await expect(bots.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
			await open('我的机器人');
			await expect(input.input).toHaveAccessibleName(/输入消息/u);
			await bots.getByRole('button', { name: '添加上下文', exact: true }).click();
			const menu = page.getByRole('menu', { name: '添加内容或上下文' });
			await expect(menu.getByRole('menuitem', { name: '上传或添加文件' })).toBeVisible();
			await expect(menu.getByRole('menuitem', { name: '检查测试遗漏' })).toHaveCount(0);
			await page.keyboard.press('Escape');
			const bounds = (await bots.boundingBox())!;
			const conversation = (await bots.locator('.ash-bots-conversation').boundingBox())!;
			expect(Math.abs(conversation.y - bounds.y)).toBeLessThan(2);
			await expect(bots.getByRole('button', { name: '新建对话', exact: true })).toHaveCount(0);
			const composer = (await bots.locator('.ash-chat-input-part').boundingBox())!;
			expect(bounds.y + bounds.height - composer.y - composer.height).toBeLessThan(24);
			const notice = page.locator('.ash-notification-close:visible').first();
			if (await notice.isVisible()) await notice.click();
			await testInfo.attach('my-bots-composer-zh-CN', { body: await page.screenshot(), contentType: 'image/png' });
			await input.waitForEditorFocus();
			const message = 'Use the personal role instructions in the collection';
			await input.waitForTypeInEditor(message);
			await open('顾问');
			await input.waitForEditorContents(value => value.includes('Advisor draft') && !value.includes(message));
			await open('我的机器人');
			await input.waitForEditorContents(value => value.includes(message) && !value.includes('Advisor draft'));
			await input.input.press('Enter');
			const recipient = page.getByRole('option', { name: /draft-helper/ });
			await expect(recipient).toBeVisible();
			await page.keyboard.press('Escape');
			await input.waitForEditorContents(value => value.includes(message));
			expect((await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.map(session => session.sessionId)).toEqual(originalSessions);
			await input.input.press('Enter');
			await recipient.click();
			await expect(bots.getByRole('log')).toContainText('Personal helper followed its instructions.');
			await expect(bots.locator('.ash-chat-input-footer')).toHaveCount(0);
			await expect(bots.getByRole('log').locator('.ash-chat-item-agentMessage .ash-chat-participant').last()).toContainText('draft-helper');
			await input.waitForEditorContents(value => !value.includes(message));
			await input.waitForEditorFocus();
			await input.waitForTypeInEditor('Explain the next step');
			await input.input.press('Enter');
			await expect(bots.getByRole('log')).toContainText('Explain the next step');
			const session = (await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.filter(session => session.title === 'draft-helper');
			expect(session).toHaveLength(1);
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], {
				sessionId: session[0]!.sessionId, threadId: session[0]!.threads[0]!.threadId,
			})).thread.turns.map(turn => turn.status)).toEqual(['completed', 'completed']);

			await open('draft-helper');
			await tree.getByText('draft-helper', { exact: true }).click({ button: 'right' });
			await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
			await input.waitForEditorFocus();
			await input.waitForTypeInEditor('@Advisor Check the next step');
			await input.input.press('Enter');
			await expect(bots.getByRole('log')).toContainText('Parent received the delegated result for advisor');
			await expect(bots.getByRole('log')).toContainText('Child completed its assigned task.');
			await expect(bots).toHaveAccessibleName('draft-helper');
			await input.waitForEditorFocus();
			await input.waitForTypeInEditor('@Reviewer Review this task');
			await input.input.press('Enter');
			await expect(bots.getByRole('log')).toContainText('Spawn failed:');
			await expect(bots.getByRole('log')).toContainText("requires inactive Skill 'builtin:skill-source:ash-release/code-review'");
			await open('我的机器人');
			await tree.getByText('我的机器人', { exact: true }).click({ button: 'right' });
			await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
			await expect(bots.getByRole('log')).not.toContainText(message);
			expect((await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.filter(session => session.title === 'draft-helper')).toHaveLength(2);
			await page.locator('[data-part="titlebar"]').getByRole('button', { name: '后退', exact: true }).click();
			const code = page.locator('.ash-window-mode-control:visible').getByRole('button', { name: '代码', exact: true });
			if (await code.getAttribute('aria-pressed') !== 'true') await code.click();
			await page.locator('.ash-sessions-list-item').getByText('draft-helper', { exact: true }).first().click();
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
			await open('顾问');
			await input.waitForEditorContents(value => value.includes('Advisor draft'));
			await expect(bots.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
		} finally { await close(); }
	});

	test('Bot item menus act on the clicked or keyboard-focused Bot', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			await client.request(APP_SERVER_METHODS['agent/roles/createUser'], {
				name: 'menu-helper', description: 'Menu target fixture', prompt: 'Check release notes.',
			});
			await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
			const tree = page.locator('.ash-bots-sidebar').getByRole('tree');
			const item = (name: string) => tree.getByRole('treeitem', { name, exact: true });
			const collection = item('我的机器人');
			await collection.getByText('我的机器人', { exact: true }).click();
			const botPage = page.locator('.ash-bots-page');
			const menu = page.getByRole('menu');
			const action = (name: string) => menu.getByRole('menuitem', { name, exact: true });
			const advisor = item('顾问');
			await expect(botPage).toHaveAccessibleName('我的机器人');
			await advisor.click({ button: 'right' });
			await expect(botPage).toHaveAccessibleName('我的机器人');
			await expect(collection).toHaveAttribute('aria-selected', 'true');
			await expect(advisor.locator('.ash-bots-tree-group')).toHaveClass(/ash-context-menu-target/);
			await expect(action('咨询顾问')).toBeDisabled();
			await expect(action('咨询顾问').locator('.ash-menu-leading-slot [data-ash-icon-id="comment-discussion"]')).toBeVisible();
			await expect(action('配置顾问')).toBeVisible();
			await expect(action('删除机器人')).toHaveCount(0);
			await testInfo.attach('bot-item-menu-zh-CN', { body: await page.screenshot(), contentType: 'image/png' });
			await page.keyboard.press('Escape');
			await expect(tree).toBeFocused();
			await expect(advisor.locator('.ash-bots-tree-group')).not.toHaveClass(/ash-context-menu-target/);
			await tree.press('Shift+F10');
			await action('更换头像').press('Enter');
			await page.getByRole('dialog', { name: '更换头像' }).getByRole('button', { name: '熊猫' }).click();
			await expect(advisor.locator('.ash-bot-avatar')).toHaveAttribute('data-portrait', '🐼');
			await expect(botPage).toHaveAccessibleName('我的机器人');

			await item('审查员').click({ button: 'right' });
			await expect(action('打开机器人')).toBeVisible();
			await expect(action('更换头像')).toBeVisible();
			await expect(action('删除机器人')).toHaveCount(0);
			await page.keyboard.press('Escape');
			await item('议题').click({ button: 'right' });
			const iconPositions = [];
			for (const [label, icon] of [['打开机器人', 'bot'], ['新建对话', 'new-chat'], ['开始处理议题', 'issues'], ['更换头像', 'image-simple']]) {
				const row = action(label);
				const slot = row.locator('.ash-menu-leading-slot');
				const glyph = slot.locator(`[data-ash-icon-id="${icon}"]`);
				await expect(glyph).toBeVisible();
				await expect(slot).toHaveAttribute('aria-hidden', 'true');
				const glyphBounds = (await glyph.boundingBox())!;
				const labelBounds = (await row.locator('.ash-button-label').boundingBox())!;
				expect(glyphBounds.x + glyphBounds.width).toBeLessThan(labelBounds.x);
				iconPositions.push(glyphBounds.x);
			}
			expect(Math.max(...iconPositions) - Math.min(...iconPositions)).toBeLessThan(1);
			await testInfo.attach('issue-bot-menu-zh-CN', { body: await page.screenshot(), contentType: 'image/png' });
			await page.keyboard.press('Escape');
			for (const [name, command] of [['工作区机器人', '选择智能体'], ['我的机器人', '创建机器人']] as const) {
				await item(name).click({ button: 'right' });
				await expect(action(command)).toBeVisible();
				await expect(action('配置顾问')).toHaveCount(0);
				await page.keyboard.press('Escape');
			}
			if (await collection.getAttribute('aria-expanded') === 'false') await tree.press('ArrowRight');
			const personal = item('menu-helper');
			await personal.click({ button: 'right' });
			await expect(action('新建对话')).toBeVisible();
			await action('编辑机器人').click();
			const edit = page.getByRole('dialog', { name: '编辑机器人' });
			await expect(edit.getByRole('textbox', { name: '机器人名称' })).toHaveValue('menu-helper');
			await page.keyboard.press('Escape');
			await personal.click({ button: 'right' });
			await action('删除机器人').click();
			const confirm = page.getByRole('dialog').filter({ hasText: '删除机器人「menu-helper」？' });
			await expect(confirm).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(personal).toBeVisible();
			await personal.click({ button: 'right' });
			await action('删除机器人').click();
			await confirm.getByRole('button', { name: '删除机器人', exact: true }).click();
			await expect(personal).toHaveCount(0);
			await expect(botPage).toHaveAccessibleName('我的机器人');

			await advisor.click({ button: 'right' });
			await action('打开机器人').click();
			await expect(botPage).toHaveAccessibleName('顾问');
		} finally { await close(); }
	});

	for (const startFromSource of [false, true]) {
		test(`Code Review composer starts a thread ${startFromSource ? 'from an active Code session' : 'without an active Code session'} and sends follow-ups to the reviewer`, { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
			const page = await workbench.openAgentsWindow(target.kind);
			const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, page);
			try {
				await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'custom-bots-fixture', apiKey: 'isolated-bots-fixture-key' });
				await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
				const sourceTitle = 'Review composer source';
				const source = startFromSource ? (await client.request(APP_SERVER_METHODS['session/create'], {
					commandId: 'review-composer-source', kind: 'code', title: sourceTitle, agent: { type: 'default' },
					executionTarget: { type: 'local', root: testWorkspace.directory },
				})).session : undefined;
				if (source) {
					await page.locator('.ash-sessions-list-item').getByText(sourceTitle, { exact: true }).click();
				}
				await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
				const bots = page.locator('.ash-bots-page');
				const card = bots.locator('.ash-sessions-chat-input-card');
				const inputPart = bots.locator('.ash-chat-input-part');
				const composer = new Editor(inputPart);
				const send = card.getByRole('button', { name: '发送', exact: true });
				await expect(composer.input).toBeVisible();
				await expect(composer.input).toHaveAccessibleName(/给审查员发消息/u);
				const tree = page.locator('.ash-bots-sidebar').getByRole('tree');
				await tree.press('Alt+F1');
				await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/当前智能体会请求该角色协助/u);
				await page.keyboard.press('Escape');
				const originalCard = await card.elementHandle();
				const bounds = await bots.boundingBox();
				const inputBounds = await inputPart.boundingBox();
				expect(bounds!.y + bounds!.height - inputBounds!.y - inputBounds!.height).toBeLessThan(24);
				await testInfo.attach('code-review-composer-zh-CN', { body: await page.screenshot(), contentType: 'image/png' });
				const firstMessage = 'Check concurrent edits';
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(firstMessage);
				await composer.input.press('Shift+Enter');
				await expect(composer.element.locator('.view-lines > .view-line')).toHaveCount(2);
				await composer.input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
				await composer.waitForEditorContents(text => text.includes(firstMessage));
				if (source) {
					await send.click();
				} else {
					await composer.input.press('Enter');
				}
				const transcript = bots.getByRole('log');
				await expect(transcript).toContainText(firstMessage);
				const session = (await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.find(session => session.title === '审查员');
				expect(session).toBeDefined();
				const sessionId = session!.sessionId;
				if (source) expect(sessionId).not.toBe(source.sessionId);
				const reviewThread = session!.threads[0];
				const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId: reviewThread!.threadId })).thread;
				await expect.poll(async () => (await read()).turns.map(turn => [turn.kind, turn.status])).toEqual([['coding', 'completed']]);
				expect(await card.evaluate((element, original) => element === original, originalCard)).toBe(true);
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor('Explain the next step');
				await card.getByRole('button', { name: '添加上下文', exact: true }).click();
				await page.getByRole('menuitem', { name: '检查测试遗漏', exact: true }).click();
				await expect(composer.input).toBeFocused();
				await composer.waitForEditorContents(text => text.includes('Explain the next step') && text.includes('这次改动还缺哪些测试？'));
				expect((await read()).turns).toHaveLength(1);
				const reviewer = tree.getByRole('treeitem', { name: /^审查员(?:,|$)/u });
				await reviewer.click({ button: 'right' });
				await page.getByRole('menuitem', { name: '更换头像', exact: true }).click();
				const avatarPicker = page.getByRole('dialog', { name: '更换头像' });
				// Use the browser's actual image decoder and file input for a local portrait.
				const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
				await avatarPicker.locator('input[type=file]').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: png });
				await expect(avatarPicker).toBeHidden();
				const image = transcript.locator('.ash-chat-item-agentMessage .ash-chat-participant-avatar img').first();
				await expect(image).toBeVisible();
				await expect(reviewer.locator('.ash-bot-avatar img')).toHaveAttribute('src', (await image.getAttribute('src'))!);
				await composer.waitForEditorContents(text => text.includes('Explain the next step'));
				await composer.input.press('Enter');
				await expect(transcript).toContainText('Explain the next step');
				await expect(transcript).toContainText('这次改动还缺哪些测试？');
				await expect.poll(async () => (await read()).turns.map(turn => [turn.kind, turn.status])).toEqual([['coding', 'completed'], ['coding', 'completed']]);

				await tree.getByRole('treeitem', { name: /^顾问(?:,|$)/u }).click();
				await expect(bots.getByRole('textbox', { name: /给审查员发消息/u })).toHaveCount(0);
				if (source) await expect(bots.getByRole('textbox', { name: /给顾问发消息/u })).toBeVisible();
				await tree.getByRole('treeitem', { name: /^审查员(?:,|$)/u }).click();
				await expect(composer.input).toHaveAccessibleName(/给审查员发消息/u);
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor('Review the remaining changes');
				await composer.input.press('Enter');
				await expect(transcript).toContainText('Review the remaining changes');
				await expect.poll(async () => (await read()).turns.map(turn => [turn.kind, turn.status])).toEqual([['coding', 'completed'], ['coding', 'completed'], ['coding', 'completed']]);
			} finally { await close(); }
		});
	}

	test('My Bots manages a personal Agent and preserves conversations when removing it', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		let page = await workbench.openAgentsWindow(target.kind);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			const { client } = connection;
			const codeMode = () => page.locator('.ash-window-mode-control:visible').getByRole('button', { name: '代码', exact: true });
			const openBots = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
			const returnToCode = async () => {
				await page.locator('[data-part="titlebar"]').getByRole('button', { name: '后退', exact: true }).click();
				if (await codeMode().getAttribute('aria-pressed') !== 'true') await codeMode().click();
			};
			const botTree = () => page.locator('.ash-bots-sidebar').getByRole('tree');
			const botPage = () => page.locator('.ash-bots-page');
			const botName = 'personal-helper';
			const projectId = 'personal-bot-project';
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: 'create-personal-bot-project', projectId, name: 'Personal Bot project', description: '', scope: 'code',
				materials: [{ kind: 'folder', path: pathToFileURL(testWorkspace.directory).href, name: 'Fixture folder' }],
			});
			const readProject = async () => (await client.request(APP_SERVER_METHODS['project/read'], { projectId, scope: 'code' })).project;
			const readUserRole = async () => (await client.request(APP_SERVER_METHODS['agent/roles/catalog'], {})).agents.find(role => role.name === botName);
			await codeMode().click();
			await openBots();
			const sidebarTitle = page.locator('[data-part="sidebar"] .ash-pane-composite-title');
			const back = sidebarTitle.getByRole('button', { name: '后退', exact: true });
			const create = sidebarTitle.getByRole('button', { name: '创建机器人', exact: true });
			const titleBounds = (await sidebarTitle.locator('.ash-sidebar-title-label').boundingBox())!;
			await expect(back).toHaveCount(0);
			expect((await create.boundingBox())!.x).toBeGreaterThan(titleBounds.x);
			await create.press('Enter');
			const dialog = page.getByRole('dialog', { name: '创建机器人', exact: true });
			await expect(dialog.getByRole('textbox', { name: '机器人名称', exact: true })).toBeFocused();
			await dialog.getByRole('textbox', { name: '机器人名称', exact: true }).fill(botName);
			await dialog.getByRole('textbox', { name: '描述', exact: true }).fill('Personal engineering helper');
			await dialog.getByRole('textbox', { name: '指令', exact: true }).fill('Personal helper fixture instructions.\nReturn concise answers.');
			await dialog.getByRole('button', { name: '更换头像', exact: true }).click();
			await page.getByRole('dialog', { name: '更换头像' }).getByRole('button', { name: '熊猫', exact: true }).click();
			await testInfo.attach('create-personal-bot', { body: await dialog.screenshot(), contentType: 'image/png' });
			await dialog.getByRole('button', { name: '创建机器人', exact: true }).click();
			await expect(dialog).toBeHidden();
			await expect(botPage()).toHaveAccessibleName(botName);
			expect((await readUserRole())?.source).toEqual({ type: 'user' });
			await expect(botPage().getByRole('textbox', { name: /给personal-helper发消息/ })).toBeVisible();
			const send = async (container: ReturnType<typeof botPage>, prompt: string) => {
				const composer = new Editor(container.locator('.ash-chat-input-part'));
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(prompt);
				await expect(container.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
				await composer.input.press('Enter');
			};
			await send(botPage(), 'Use the personal role instructions in Bots');
			await expect(botPage().getByRole('log')).toContainText('Personal helper followed its instructions.');
			await expect(botTree().getByRole('treeitem', { name: /^personal-helper(?:,|$)/u })
				.locator('.ash-bots-message-preview')).toHaveText('Personal helper followed its instructions.');
			expect((await readProject()).sessionIds).toEqual([]);
			const personalSession = (await client.request(APP_SERVER_METHODS['session/list'], {})).sessions.find(session => session.title === botName);
			expect(personalSession).toBeDefined();

			page = await workbench.reopenAgentsWindow(application, page);
			await expect(botTree().or(codeMode()).filter({ visible: true }).first()).toBeVisible();
			if (!await botTree().isVisible()) {
				await codeMode().click();
				await openBots();
			}
			await botTree().getByRole('treeitem', { name: /^personal-helper(?:,|$)/u }).click();
			await expect(botPage().getByRole('log')).toContainText('Personal helper followed its instructions.');
			await expect(botPage().getByRole('log').locator('.ash-chat-item-agentMessage .ash-chat-participant-avatar').first()).toHaveAttribute('data-portrait', '🐼');
			await returnToCode();
			const project = page.getByRole('button', { name: 'Personal Bot project', exact: true });
			const manager = page.getByRole('dialog', { name: '机器人管理', exact: true });
			const botRow = (name: string) => manager.getByRole('list', { name: '项目机器人', exact: true }).getByRole('listitem')
				.filter({ has: page.getByText(name, { exact: true }) });
			const openManager = async () => {
				await project.press('Shift+F10');
				await page.getByRole('menuitem', { name: '机器人管理', exact: true }).press('Enter');
				await expect(manager).toBeVisible();
			};
			const addPersonalBot = async () => {
				const add = manager.getByRole('button', { name: '添加机器人', exact: true });
				await expect(add).toBeEnabled();
				await add.press('Enter');
				const search = manager.getByRole('textbox', { name: '搜索机器人' });
				await expect(search).toBeFocused();
				await search.fill(botName);
				await manager.getByRole('button', { name: `添加 ${botName}`, exact: true }).press('Enter');
				await expect(search).toBeFocused();
				await expect(botRow(botName)).toContainText('@personal-helper · 我的机器人');
			};
			const setPersonalDefault = async () => {
				await botRow(botName).getByRole('button', { name: `将 ${botName} 设为默认`, exact: true }).press('Enter');
				await expect(botRow(botName).getByText('默认', { exact: true })).toBeVisible();
			};
			await openManager();
			await expect(botRow('Ash').getByText('默认', { exact: true })).toBeVisible();
			await expect(manager.getByRole('heading', { name: '项目机器人', exact: true })).toBeFocused();
			await page.keyboard.press('Tab');
			await page.keyboard.press('Tab');
			await expect(manager.getByRole('button', { name: '添加机器人', exact: true })).toBeFocused();
			expect((await readProject()).defaultTeamId).toBeUndefined();
			await addPersonalBot();
			await expect.poll(async () => (await readProject()).defaultTeamId).toBeTruthy();
			const teamId = (await readProject()).defaultTeamId!;
			const readTeam = async () => (await client.request(APP_SERVER_METHODS['team/read'], { teamId })).team;
			await expect.poll(async () => (await readTeam()).members.find(member => member.name === botName)?.role)
				.toEqual({ type: 'exact', source: { type: 'user' }, name: botName });
			await setPersonalDefault();
			await manager.getByRole('textbox', { name: '搜索机器人' }).fill('');
			await testInfo.attach('project-bot-management-zh-CN', { body: await manager.screenshot(), contentType: 'image/png' });
			await page.keyboard.press('Escape');
			await expect(manager).toBeHidden();
			await expect(project).toBeFocused();
			await expect.poll(async () => {
				const team = await readTeam();
				return team.members.find(member => member.agentId === team.coordinatorId)?.name;
			}).toBe(botName);
			await project.press('Shift+F10');
			await page.getByRole('menuitem', { name: '在此项目中新建对话', exact: true }).click();
			const chat = page.locator('.ash-sessions-chat-slot.active:visible');
			await send(chat, 'Use the personal role instructions in the project');
			await expect(chat.getByRole('log')).toContainText('Personal helper followed its instructions.');
			await expect(chat.getByRole('log')).not.toContainText('Use the personal role instructions in Bots');
			const [sessionId] = (await readProject()).sessionIds;
			expect(sessionId).toBeTruthy();

			const teamBeforeEdit = await readTeam();
			await openBots();
			await botTree().getByRole('treeitem', { name: /^personal-helper(?:,|$)/u }).click();
			await botTree().press('Shift+F10');
			await page.getByRole('menuitem', { name: '编辑机器人', exact: true }).press('Enter');
			const edit = page.getByRole('dialog', { name: '编辑机器人', exact: true });
			const name = edit.getByRole('textbox', { name: '机器人名称', exact: true });
			const description = edit.getByRole('textbox', { name: '描述', exact: true });
			const instructions = edit.getByRole('textbox', { name: '指令', exact: true });
			await expect(name).toHaveValue(botName);
			await expect(name).toHaveJSProperty('readOnly', true);
			await expect(description).toBeFocused();
			await expect(description).toHaveValue('Personal engineering helper');
			await expect(instructions).toHaveValue('Personal helper fixture instructions.\nReturn concise answers.');
			await description.fill('Updated personal engineering helper');
			await instructions.fill('Revised helper fixture instructions.\nUse the updated rules.');
			await testInfo.attach('edit-personal-bot', { body: await edit.screenshot(), contentType: 'image/png' });
			await edit.getByRole('button', { name: '保存', exact: true }).click();
			await expect(edit).toBeHidden();
			await expect(botTree()).toBeFocused();
			expect((await readUserRole())?.description).toBe('Updated personal engineering helper');
			expect(await readTeam()).toEqual(teamBeforeEdit);
			await returnToCode();
			await expect(chat.getByRole('log')).toContainText('Personal helper followed its instructions.');
			await send(chat, '@personal-helper Continue the current project conversation');
			// The parent remains the same coordinator when the user requests help from a named member.
			await expect(chat.getByRole('log')).toContainText('Parent received the delegated result for ' + teamBeforeEdit.coordinatorId);
			expect((await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: sessionId!, threadId: sessionId! })).thread.agentId).toBe(teamBeforeEdit.coordinatorId);

			await project.press('Shift+F10');
			await page.getByRole('menuitem', { name: '在此项目中新建对话', exact: true }).click();
			await send(chat, 'Use the personal role instructions in a new project task');
			await expect(chat.getByRole('log')).toContainText('Personal helper used its updated instructions.');
			expect((await readProject()).sessionIds).toHaveLength(2);
			expect(await readTeam()).toEqual(teamBeforeEdit);

			const ashId = teamBeforeEdit.members.find(member => member.name === 'Ash')!.agentId;
			const originalTasks = (await readProject()).sessionIds;
			await openManager();
			const remove = botRow(botName).getByRole('button', { name: `移除 ${botName}`, exact: true });
			await remove.press('Enter');
			const confirmRemoval = page.getByRole('dialog').filter({ has: page.getByText(`从项目中移除 ${botName}？`, { exact: true }) });
			await expect(confirmRemoval).toContainText('Ash 将接手新任务。已有任务和对话会保留。');
			await page.keyboard.press('Escape');
			await expect(confirmRemoval).toBeHidden();
			await expect(remove).toBeFocused();
			expect(await readTeam()).toEqual(teamBeforeEdit);
			await remove.press('Enter');
			await confirmRemoval.getByRole('button', { name: '移除', exact: true }).click();
			await expect(botRow(botName)).toHaveCount(0);
			await expect(botRow('Ash').getByText('默认', { exact: true })).toBeVisible();
			await manager.getByRole('button', { name: '完成', exact: true }).press('Enter');
			await expect.poll(async () => {
				const team = await readTeam();
				return [team.revision, team.coordinatorId, team.members.map(member => member.agentId)];
			}).toEqual([teamBeforeEdit.revision + 1, ashId, [ashId]]);
			expect((await readUserRole())?.description).toBe('Updated personal engineering helper');
			expect((await readProject()).sessionIds).toEqual(originalTasks);
			await project.press('Shift+F10');
			await page.getByRole('menuitem', { name: '在此项目中新建对话', exact: true }).click();
			await send(chat, 'Verify project fallback');
			await expect(chat.getByRole('log')).toContainText('Source-only answer');
			const fallbackSession = (await readProject()).sessionIds.find(id => !originalTasks.includes(id));
			expect(fallbackSession).toBeTruthy();
			const { thread: ashThread } = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: fallbackSession!, threadId: fallbackSession! });
			expect(ashThread.agentId).toBe(ashId);

			await openManager();
			await addPersonalBot();
			await expect.poll(async () => (await readTeam()).members.some(member => member.name === botName)).toBe(true);
			await setPersonalDefault();
			await manager.getByRole('button', { name: '完成', exact: true }).click();
			await expect.poll(async () => (await readTeam()).coordinatorId).not.toBe(ashId);
			const teamBeforeDelete = await readTeam();
			await client.request(APP_SERVER_METHODS['team/command'], {
				teamId, commandId: 'remove-ash-through-team-settings', expectedRevision: teamBeforeDelete.revision,
				command: { type: 'removeMember', agentId: ashId },
			});
			const otherProjectId = 'other-personal-bot-project';
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: 'create-other-personal-bot-project', projectId: otherProjectId, name: 'Other Bot project', description: '', scope: 'code', materials: [],
			});
			const { project: other } = await client.request(APP_SERVER_METHODS['project/team/ensure'], { projectId: otherProjectId, coordinatorResponsibility: 'Handle new tasks.' });
			const otherTeamId = other.defaultTeamId!;
			const { team: otherTeam } = await client.request(APP_SERVER_METHODS['team/read'], { teamId: otherTeamId });
			const otherMember = { agentId: 'other-personal-bot-member', name: botName, responsibility: 'Help with tasks.', role: { type: 'exact', source: { type: 'user' }, name: botName } } as const;
			await client.request(APP_SERVER_METHODS['team/command'], {
				teamId: otherTeamId, commandId: 'add-other-personal-bot-member', expectedRevision: otherTeam.revision,
				command: { type: 'addMember', member: otherMember },
			});

			await openBots();
			const personalBot = botTree().getByRole('treeitem', { name: /^personal-helper(?:,|$)/u });
			await personalBot.click();
			await botTree().press('Shift+F10');
			await page.getByRole('menuitem', { name: '删除机器人', exact: true }).press('Enter');
			const confirmDelete = page.getByRole('dialog').filter({ hasText: `删除机器人「${botName}」？` });
			await expect(confirmDelete).toContainText('已有对话仍可在代码页面打开。');
			await testInfo.attach('delete-personal-bot', { body: await confirmDelete.screenshot(), contentType: 'image/png' });
			await confirmDelete.getByRole('button', { name: '删除机器人', exact: true }).click();
			await expect(personalBot).toHaveCount(0);
			await expect(botTree()).toBeFocused();
			expect(await readUserRole()).toBeUndefined();
			const teamAfterDelete = await readTeam();
			expect(teamAfterDelete.coordinatorId).toBe(ashId);
			expect(teamAfterDelete.members.map(member => member.role)).toEqual([{ type: 'default' }]);
			const { team: remaining } = await client.request(APP_SERVER_METHODS['team/read'], { teamId: otherTeamId });
			expect(remaining.coordinatorId).toBe(otherTeam.coordinatorId);
			expect(remaining.members).toEqual(otherTeam.members);
			await expect(client.request(APP_SERVER_METHODS['team/command'], {
				teamId: otherTeamId, commandId: 'retry-from-stale-bot-picker', expectedRevision: remaining.revision,
				command: { type: 'addMember', member: otherMember },
			})).rejects.toMatchObject({ errorName: 'ResourceNotFound' });
			expect((await readProject()).sessionIds).toEqual(expect.arrayContaining(originalTasks));
			const { session: preserved } = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: sessionId! });
			expect(preserved?.threads.some(thread => thread.threadId === sessionId)).toBe(true);
			const { thread: preservedThread } = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: sessionId!, threadId: sessionId! });
			expect(preservedThread.turns).toHaveLength(2);
			await returnToCode();
			await page.locator(`[data-item="session:${personalSession!.sessionId}"]`).getByText(botName, { exact: true }).click();
			await expect(chat.getByRole('log')).toContainText('Personal helper followed its instructions.');
			await send(chat, 'Use the personal role instructions after deletion');
			await expect(chat.getByRole('log').getByText('Personal helper followed its instructions.', { exact: true })).toHaveCount(2);
		} finally { await connection.close(); }
	});

	test('A project Team supplies the default Bot and handles explicit mentions under one Session', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const directory = join(testWorkspace.directory, '.ash', 'agents');
		await mkdir(directory, { recursive: true });
		await writeFile(join(directory, 'fixture-project-bot.md'), '---\nname: fixture-project-bot\ndescription: Works on tasks for the fixture project.\nrequiredSkills: ["builtin:skill-source:ash-release/code-review"]\n---\nProject fixture role instructions.\n');
		const page = await workbench.openAgentsWindow(target.kind);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			const { client } = connection;
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['config/update'], {
				commandId: 'project-bots-advisor', expectedRevision: config.revision,
				advisor: { enabled: true, model: { provider: 'custom-bots-fixture', model: 'gpt-6.1-sol' }, maxCalls: 2, maxOutputTokens: 2048 },
			});
			const projectId = 'project-bots-fixture';
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: 'create-project-bots-fixture', projectId, name: 'Project Bots fixture', description: '', scope: 'code',
				materials: [{ kind: 'folder', path: pathToFileURL(testWorkspace.directory).href, name: 'Fixture folder' }],
			});
			const readProject = async () => (await client.request(APP_SERVER_METHODS['project/read'], { projectId, scope: 'code' })).project;
			const readTeam = async () => {
				const { defaultTeamId } = await readProject();
				return defaultTeamId ? (await client.request(APP_SERVER_METHODS['team/read'], { teamId: defaultTeamId })).team : undefined;
			};
			await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			const project = page.locator(`.ash-sessions-list:visible [data-project-id="${projectId}"]`);
			const more = project.getByRole('button', { name: '更多项目操作', exact: true });
			await project.getByRole('button', { name: 'Project Bots fixture', exact: true }).hover();
			await more.click();
			await page.getByRole('menuitem', { name: '机器人管理', exact: true }).click();
			const manager = page.getByRole('dialog', { name: '机器人管理', exact: true });
			await manager.getByRole('button', { name: '添加机器人', exact: true }).click();
			const addBot = async (name: string) => {
				await manager.getByRole('textbox', { name: '搜索机器人' }).fill(name);
				await manager.getByRole('button', { name: `添加 ${name}`, exact: true }).click();
				await expect(manager.getByRole('list', { name: '项目机器人', exact: true }).getByText(name, { exact: true })).toBeVisible();
			};
			await addBot('fixture-project-bot');
			await expect.poll(async () => (await readTeam())?.members.map(member => member.name).sort()).toEqual(['Ash', 'fixture-project-bot']);
			await addBot('顾问');
			await expect.poll(async () => (await readTeam())?.members.length).toBe(3);
			const members = manager.getByRole('list', { name: '项目机器人', exact: true });
			await manager.getByRole('textbox', { name: '搜索机器人' }).fill('审查员');
			await expect(manager.getByRole('button', { name: '添加 审查员', exact: true })).toBeVisible();
			await expect(members.getByRole('button', { name: '将 顾问 设为默认', exact: true })).toBeVisible();
			await addBot('议题');
			const makeFixtureDefault = manager.getByRole('button', { name: '将 fixture-project-bot 设为默认' });
			await makeFixtureDefault.click();
			await manager.getByRole('button', { name: '将 Ash 设为默认' }).click();
			await expect(manager.getByRole('listitem').filter({ has: page.getByText('Ash', { exact: true }) }).getByText('默认', { exact: true })).toBeVisible();
			await makeFixtureDefault.click();
			await manager.getByRole('button', { name: '移除 议题' }).click();
			await expect(manager.getByRole('list', { name: '项目机器人', exact: true }).getByText('议题', { exact: true })).toHaveCount(0);
			await expect.poll(async () => {
				const team = await readTeam();
				return team?.members.find(member => member.agentId === team.coordinatorId)?.name;
			}).toBe('fixture-project-bot');
			const team = (await readTeam())!;
			expect(team.members.some(member => member.name === '审查员')).toBe(false);
			await manager.getByRole('button', { name: '完成', exact: true }).click();
			await project.getByRole('button', { name: 'Project Bots fixture', exact: true }).press('Shift+F10');
			await page.getByRole('menuitem', { name: '在此项目中新建对话', exact: true }).click();
			const chat = page.locator('.ash-sessions-chat-slot.active:visible');
			const composer = new Editor(chat.locator('.ash-chat-input-part'));
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('Prove project default');
			await composer.input.press('Enter');
			await expect(chat.getByRole('log')).toContainText('Project default received the task.');
			const [sessionId] = (await readProject()).sessionIds;
			expect(sessionId).toBeTruthy();
			const read = (threadId = sessionId!) => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: sessionId!, threadId });
			expect((await read()).thread.agentId).toBe(team.coordinatorId);

			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('@');
			await expect(page.getByText('智能体', { exact: true }).filter({ visible: true })).toBeVisible();
			await page.getByRole('option', { name: /@Ash/u }).click();
			await composer.waitForTypeInEditor('Prove project mention');
			await composer.input.press('Enter');
			const readBranches = async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: sessionId! })).session?.threads ?? [];
			await expect(chat.getByRole('log')).toContainText('Parent received the delegated result for ' + team.members.find(member => member.name === 'Ash')!.agentId);
			const delegated = (await readBranches()).find(thread => thread.title === team.members.find(member => member.name === 'Ash')!.agentId)!;
			expect((await read(delegated.threadId)).thread.agentId).toBe(team.members.find(member => member.name === 'Ash')!.agentId);
			for (const [handle, name] of [['Advisor', team.members.find(member => member.role.type === 'exact' && member.role.name === 'advisor')!.agentId], ['Reviewer', 'code-review']]) {
				await composer.waitForTypeInEditor(`@${handle} Check this task`);
				await composer.input.press('Enter');
				await expect(chat.getByRole('log')).toContainText('Parent received the delegated result for ' + name);
			}
			expect((await read()).thread.turns.map(turn => turn.kind)).toEqual(['coding', 'coding', 'coding', 'coding']);
			expect(await readBranches()).toHaveLength(4);
			await expect(chat.getByRole('log')).toContainText('Child completed its assigned task.');
		} finally { await connection.close(); }
	});

	test('Bots routes Reviewer, Advisor, Issue and workspace roles to their existing owners', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const roleDirectory = join(testWorkspace.directory, '.ash', 'agents');
		await mkdir(roleDirectory, { recursive: true });
		await writeFile(join(roleDirectory, 'fixture-agent.md'), '---\nname: fixture-agent\ndescription: Answers fixture questions.\n---\nFixture role instructions.\n');
		const page = await workbench.openAgentsWindow(target.kind);
		const connection = await connectProfile(application, undefined, testWorkspace.directory, page);
		try {
			const { client } = connection;
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			const model = { provider: 'custom-bots-fixture', model: 'gpt-6.1-sol' };
			await client.request(APP_SERVER_METHODS['config/update'], {
				commandId: 'bots-fixture-advisor', expectedRevision: config.revision,
				advisor: { model, enabled: true, maxCalls: 3, maxOutputTokens: 2048 },
			});
			const created = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'bots-roles-source', kind: 'code', title: 'Bots fixture source', agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			const sessionId = created.session.sessionId;
			const threadId = created.session.threads[0]!.threadId;
			const source = { sessionId, threadId };
			const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], source);
			await client.request(APP_SERVER_METHODS['session/request'], {
				sessionId, commandId: 'bots-roles-seed', request: {
					type: 'startTurn', threadId, expectedSequence: (await read()).thread.sequence, model,
					input: [{ type: 'text', text: 'Role fixture seed' }],
				},
			});
			await expect.poll(async () => (await read()).thread.turns.at(-1)?.status).toBe('completed');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			await page.locator('.ash-sessions-list-item').filter({ hasText: 'Bots fixture source' }).click();
			const chat = page.locator('.ash-sessions-chat-slot.active:visible');
			const codeComposer = new Editor(chat.locator('.ash-chat-input-part'));
			await codeComposer.waitForEditorFocus();
			await codeComposer.waitForTypeInEditor('@Reviewer Check the fixture changes');
			await codeComposer.input.press('Enter');
			await expect(chat.getByRole('log')).toContainText('Parent received the delegated result for code-review');
			await expect(chat.getByRole('log')).toContainText('Child completed its assigned task.');
			await codeComposer.waitForEditorFocus();
			await codeComposer.waitForTypeInEditor('Unsent Code draft');
			const openBots = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: '机器人', exact: true }).click();
			await openBots();
			const bots = page.locator('.ash-bots-page');
			const sidebar = page.locator('.ash-bots-sidebar');
			const prompt = page.locator('.ash-quick-input-host input:visible');
			const submit = async (message: string) => {
				const composer = new Editor(chat.locator('.ash-chat-input-part'));
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(message);
				await composer.input.press('Enter');
			};

			const reviewer = new Editor(bots.locator('.ash-chat-input-part'));
			await reviewer.waitForEditorFocus();
			await reviewer.waitForTypeInEditor('Check concurrent edits');
			await reviewer.input.press('Enter');
			await expect(bots.getByRole('log')).toContainText('Independent review completed.');
			await expect(bots.getByRole('log')).not.toContainText('Role fixture seed');
			expect((await read()).thread.turns).toHaveLength(2);

			await sidebar.getByRole('treeitem', { name: /^顾问(?:,|$)/u }).click({ button: 'right' });
			await page.getByRole('menuitem', { name: '咨询顾问', exact: true }).click();
			await prompt.fill('Check the migration plan');
			await prompt.press('Enter');
			await expect.poll(async () => (await read()).thread.turns.map(turn => turn.kind)).toEqual(['coding', 'coding', 'advisor']);
			await openBots();
			await sidebar.getByRole('treeitem', { name: /^顾问(?:,|$)/u }).click();
			const advisorComposer = new Editor(bots.locator('.ash-chat-input-part'));
			await advisorComposer.waitForEditorFocus();
			await advisorComposer.waitForTypeInEditor('Check the migration plan again');
			await advisorComposer.input.press('Enter');
			await expect(bots.getByRole('log')).toContainText('Advisor recommends checking saved drafts.');
			await expect(bots.getByRole('log')).not.toContainText('Role fixture seed');
			expect((await read()).thread.turns).toHaveLength(3);

			await sidebar.getByRole('treeitem', { name: '工作区机器人', exact: true }).click();
			await sidebar.getByText('工作区机器人', { exact: true }).click({ button: 'right' });
			await page.getByRole('menuitem', { name: '选择智能体', exact: true }).click();
			await page.getByRole('option', { name: /fixture-agent/ }).click();
			await expect(bots).toBeHidden();
			await expect(page.getByText('智能体：fixture-agent', { exact: true })).toBeVisible();
			await submit('Prove workspace routing');
			await expect(chat.getByRole('log')).toContainText('Workspace role received the task.');

			await openBots();
			await sidebar.getByText('工作区机器人', { exact: true }).click();
			const workspaceInput = new Editor(bots.locator('.ash-chat-input-part'));
			await workspaceInput.waitForEditorFocus();
			await workspaceInput.waitForTypeInEditor('Prove workspace routing from the Bot composer');
			await workspaceInput.input.press('Enter');
			await page.getByRole('option', { name: /fixture-agent/ }).click();
			await expect(bots.getByRole('log')).toContainText('Workspace role received the task.');
			await expect(bots.getByRole('log').locator('.ash-chat-item-agentMessage .ash-chat-participant').last()).toContainText('fixture-agent');

			await sidebar.getByRole('treeitem', { name: '议题', exact: true }).click();
			await sidebar.getByText('议题', { exact: true }).click({ button: 'right' });
			await page.getByRole('menuitem', { name: '开始处理议题', exact: true }).click();
			await expect(bots).toBeHidden();
			await expect(page.getByText('智能体：issue', { exact: true })).toBeVisible();
			await submit('Prove issue routing');
			// No Marketplace connector or GitHub account is configured. Launch is local and does not access a repository.
			await expect(chat.getByRole('log')).toContainText('Issue coordinator received the GitHub workflow.');
		} finally { await connection.close(); }
	});
});

test.describe('Localized inline follow-ups', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('/btw keeps a multi-turn follow-up inline and /side opens a separate conversation', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const { directory } = testWorkspace;
		let page = await workbench.openAgentsWindow(target.kind, 'code');
		const { client, close } = await connectProfile(application, undefined, directory, page);
		try {
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'custom-bots-fixture', apiKey: 'isolated-bots-fixture-key' });
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'inline-follow-up-session', kind: 'code', title: 'Inline follow-up source', agent: { type: 'default' },
				executionTarget: { type: 'local', root: directory },
			});
			const threadId = session.threads[0]!.threadId;
			const source = { sessionId: session.sessionId, threadId };
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], source)).thread;
			await client.request(APP_SERVER_METHODS['session/request'], {
				sessionId: source.sessionId, commandId: 'inline-follow-up-original-turn',
				request: {
					type: 'startTurn', threadId, expectedSequence: (await read()).sequence,
					input: [{ type: 'text', text: 'Establish a main topic' }],
					model: { provider: 'custom-bots-fixture', model: 'gpt-6.1-sol' }, approvalMode: 'bypassPermissions',
				},
			});
			await expect.poll(async () => (await read()).turns.at(-1)?.status).toBe('completed');
			const main = () => page.locator(`.ash-chat[data-thread-id="${threadId}"]:visible`);
			const submit = async (text: string) => {
				const composer = new Editor(main().locator('.ash-chat-input-part'));
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(text);
				await composer.input.press('Enter');
			};
			await page.locator('.ash-sessions-list-item').getByText('Inline follow-up source', { exact: true }).click();
			await expect(main().getByRole('log')).toContainText('Source-only answer');
			await submit('/btw Explain the inline marker');
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: source.sessionId }))
				.session?.threads.find(thread => thread.threadId !== threadId)?.origin).toMatchObject({ type: 'sideChat', presentation: 'inline', parentThreadId: threadId });
			const followUps = () => main().locator('.ash-chat-inline-follow-up');
			const followUp = () => followUps().first();
			await expect(followUp().locator('summary')).toHaveText('顺问 · Explain the inline marker');
			await expect(followUp()).toContainText('The inline marker is local.');
			await expect(page.locator('.ash-sessions-chat-slot:visible .ash-chat[data-thread-id]')).toHaveCount(1);
			await expect(page.locator('.ash-sessions-list-item:visible')).toHaveCount(1);
			const input = followUp().getByRole('textbox', { name: '继续顺问' });
			await input.fill('Continue the inline topic');
			await followUp().getByRole('button', { name: '发送顺问', exact: true }).click();
			await expect(followUp()).toContainText('Inline follow-up retained its question.');
			expect((await read()).turns).toHaveLength(1);
			await submit('Verify isolated main');
			await expect(main().getByRole('log')).toContainText('The main context is isolated.');
			await expect(main().getByRole('log')).toHaveAttribute('aria-busy', 'false');
			await followUp().getByRole('button', { name: '引用到主对话', exact: true }).last().click();
			await submit('Use the referenced reply');
			await expect(main().getByRole('log')).toContainText('The main context received the explicit reference.');
			await expect(main().getByRole('log')).toHaveAttribute('aria-busy', 'false');
			await submit('/btw Explain the inline marker again');
			await expect(followUps()).toHaveCount(2);
			await expect(followUps().last()).toContainText('The inline marker is local.');
			await followUps().last().locator('summary').press('Enter');
			await expect(followUps().last()).not.toHaveAttribute('open', '');

			page = await workbench.reopenAgentsWindow(application, page);
			await expect(followUps()).toHaveCount(2);
			await expect(followUp().locator('summary')).toBeVisible();
			if (!await followUp().evaluate(node => (node as HTMLDetailsElement).open)) await followUp().locator('summary').press('Enter');
			await expect(followUp()).toContainText('Inline follow-up retained its question.');
			await expect(page.locator('.ash-sessions-list-item:visible')).toHaveCount(1);
			await submit('/side Explore a separate topic');
			const side = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
			await expect(side.getByRole('log')).toContainText('A separate reply.');
			await expect(side).not.toHaveAttribute('data-thread-id', threadId);
			await expect(main()).toBeVisible();
			await expect(main().getByRole('log')).not.toContainText('A separate reply.');
		} finally { await close(); }
	});
});

test.describe('Code slash commands with a saved review preference', () => {
	test.use({ electronUserSettings: { 'sessions.codeReview.delivery': 'separate' } });

	test('Code slash commands preserve the draft and run reviews in its conversation', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const { directory } = testWorkspace;
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const { client, close } = await connectProfile(application, undefined, directory, page);
		try {
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'custom-bots-fixture', apiKey: 'isolated-bots-fixture-key' });
			const project = 'Slash review fixture';
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: 'slash-review-project', projectId: 'slash-review-project',
				name: project, scope: 'code', description: '',
				materials: [{ kind: 'folder', name: project, path: pathToFileURL(directory).href }],
			});
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			const chat = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
			await expect(chat).toHaveAttribute('data-untitled-session-id', /.+/u);
			await chat.locator('.ash-sessions-workspace-picker').click();
			await page.getByRole('menuitemradio', { name: project, exact: true }).click();
			const composer = new Editor(chat.locator('.ash-chat-input-part'));
			const draftId = (await chat.getAttribute('data-untitled-session-id'))!;
			const errors = page.locator('.ash-notification-host');
			for (const [command, error] of [
				['/compact keep the decision', 'Send a message in this conversation before compacting context.'],
				['/team status', 'Open a conversation with an existing task before running this workflow command.'],
			]) {
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(command);
				await composer.input.press('Enter');
				await expect(errors.getByText(error, { exact: true })).toBeVisible();
				await expect(chat).toHaveAttribute('data-untitled-session-id', draftId);
				await expect(chat).not.toHaveAttribute('data-thread-id', /.+/u);
				await composer.input.press('ControlOrMeta+A');
				await composer.input.press('Backspace');
			}
			const submitReview = async (focus: string) => {
				await composer.waitForEditorFocus();
				await composer.waitForTypeInEditor(`/review ${focus}`);
				await composer.input.press('Enter');
			};
			await submitReview('Check the first review');
			await expect(chat.getByRole('log')).toContainText('Independent review completed.');
			const sessionId = (await chat.getAttribute('data-session-id'))!;
			const threadId = (await chat.getAttribute('data-thread-id'))!;
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			await expect.poll(async () => (await read()).turns.map(turn => [turn.kind, turn.status])).toEqual([['review', 'completed']]);
			await expect(chat.getByRole('log')).toHaveAttribute('aria-busy', 'false');
			await submitReview('Check the second review');
			await expect.poll(async () => (await read()).turns.map(turn => [turn.kind, turn.status])).toEqual([['review', 'completed'], ['review', 'completed']]);
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			const catalog = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId });
			expect(catalog.session?.threads.map(thread => thread.threadId)).toEqual([threadId]);
			await expect(page.locator('.ash-sessions-list-item:visible')).toHaveCount(1);
			await expect(chat.getByRole('log')).toHaveAttribute('aria-busy', 'false');
			await composer.waitForEditorFocus();
			await composer.waitForTypeInEditor('/new');
			await composer.input.press('Escape');
			await composer.input.press('Enter');
			await expect(chat).toHaveAttribute('data-untitled-session-id', /.+/u);
			await expect(chat).not.toHaveAttribute('data-thread-id', /.+/u);
		} finally { await close(); }
	});
});

test('Code Review opens its saved comparison and continues dedicated reviews in Code', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, webAppServer, workbench, testWorkspace }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const setup = await connectProfile(application, webAppServer, testWorkspace.directory, page, { directoryGrantsHost: !!webAppServer });
	try {
		if (webAppServer) {
			const grants = await setup.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
			await setup.client.request(APP_SERVER_METHODS['config/directoryGrants/set'], {
				commandId: 'bots-fixture-directory', expectedRevision: grants.revision, path: testWorkspace.directory,
				permissions: ['readFiles', 'writeFiles', 'executeCommands', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository', 'mutateRepository'],
			});
		}
		await setup.client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'custom-bots-fixture', apiKey: 'isolated-bots-fixture-key' });
	} finally { await setup.close(); }
	// The browser connection seeds changes in the same directory runtime that the UI reads.
	const connection = await connectProfile(application, webAppServer, testWorkspace.directory, page);
	const { client } = connection;
	try {
		const created = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: 'bots-fixture-session', kind: 'code', title: 'Code Review source', agent: { type: 'default' },
			executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const sessionId = created.session.sessionId;
		const threadId = created.session.threads[0]!.threadId;
		const source = { sessionId, threadId };
		const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], source);
		await client.request(APP_SERVER_METHODS['session/request'], {
			sessionId, commandId: 'bots-fixture-source-turn',
			request: {
				type: 'startTurn', threadId, expectedSequence: (await read()).thread.sequence,
				input: [{ type: 'text', text: 'Source-only prompt' }],
				model: { provider: 'custom-bots-fixture', model: 'gpt-6.1-sol' },
				approvalMode: 'bypassPermissions',
			},
		});
		await expect.poll(async () => (await read()).thread.turns.at(-1)?.status).toBe('completed');
		const results = (await read()).thread.turns.at(-1)!.items.filter(item => item.type === 'toolResult');
		expect(results).toEqual([expect.objectContaining({ isError: false })]);
		const changeSets = async () => (await client.request(APP_SERVER_METHODS['turnChanges/list'], source)).changeSets;
		await expect.poll(async () => (await changeSets())[0]?.captureState).toBe('sealed');
		const capture = (await changeSets())[0]!;
		const comparison = await client.request(APP_SERVER_METHODS['turnChanges/read'], { ...source, changeSetId: capture.changeSetId });
		expect(comparison.files.map(file => file.path)).toEqual(['review.ts']);
		const modeControl = page.locator('.ash-window-mode-control');
		const code = modeControl.getByRole('button', { name: 'Code', exact: true });
		await code.click();
		await page.locator('.ash-sessions-list-item').filter({ hasText: 'Code Review source' }).click();
		await new QuickAccess(page).runCommand('sessions.openCodeReview');
		const comparisonEditor = page.locator('.ash-session-code-review-editor:visible');
		const multiDiff = comparisonEditor.locator('.stanza-multi-diff-editor');
		const modifiedLines = comparisonEditor.locator('.stanza-diff-editor-side.modified .view-line');
		const reviewedLine = modifiedLines.filter({ hasText: reviewedText });
		await expect(comparisonEditor).toContainText('const answer = 42;');
		await expect(modeControl).toBeVisible();
		await expect(reviewedLine).not.toBeInViewport();
		const lineHeight = await modifiedLines.filter({ hasText: 'const answer = 42;' }).evaluate(element => element.getBoundingClientRect().height);
		await multiDiff.hover();
		await page.mouse.wheel(0, (reviewLine - 6) * lineHeight);
		await expect(reviewedLine).toBeInViewport();
		await comparisonEditor.locator('.stanza-diff-editor-side.modified .line-numbers').getByText(String(reviewLine), { exact: true }).hover({ force: true });
		await comparisonEditor.getByRole('button', { name: `Add comment on line ${reviewLine}`, exact: true }).click();
		await comparisonEditor.getByRole('textbox', { name: 'Comment for the agent' }).fill('Check the order');
		await comparisonEditor.getByRole('button', { name: 'Save Draft', exact: true }).click();
		await comparisonEditor.getByRole('button', { name: 'Send to Code Review', exact: true }).click();
		const chat = page.locator('.ash-sessions-chat-slot.active:visible');
		const transcript = chat.getByRole('log');
		await expect(transcript).toContainText('Review reply from Code Review');
		await expect(transcript).toHaveAttribute('aria-busy', 'false');
		const review = (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session!.threads.find(thread => thread.title === 'Review review.ts')!;
		expect(review.threadId).not.toBe(threadId);
		const composer = new Editor(chat.locator('.ash-chat-input-part'));
		await composer.waitForEditorFocus();
		await composer.waitForTypeInEditor('Explain the next step');
		await composer.input.press('Enter');
		await expect(transcript).toContainText('Follow-up from Code Review');
		await transcript.locator('.ash-chat-item-agentMessage').filter({ hasText: 'Review reply from Code Review' }).hover();
		await transcript.getByRole('button', { name: 'Review comments', exact: true }).last().click();
		await expect(comparisonEditor).toContainText('Saved comparison');
		await expect(comparisonEditor.getByRole('button', { name: /review.ts, line 160 Check the order/u })).toBeVisible();
		await testInfo.attach('saved-code-review', { body: await comparisonEditor.screenshot(), contentType: 'image/png' });
		expect((await read()).thread.turns).toHaveLength(1);
		await page.locator('.ash-sessions-list-item').getByText('Code Review source', { exact: true }).click();
		await new QuickAccess(page).runCommand('sessions.codeReview.runInNewConversation');
		const dedicated = async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.threads.find(thread => thread.title === 'Review saved changes');
		await expect.poll(async () => (await dedicated())?.threadId).toBeTruthy();
		const reviewId = (await dedicated())!.threadId;
		const reviewTurns = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId: reviewId })).thread.turns.filter(turn => turn.kind === 'review');
		await expect.poll(async () => (await reviewTurns()).map(turn => turn.status)).toEqual(['completed']);
		await expect(transcript).toContainText('Independent review completed.');
		await expect(transcript).toHaveAttribute('aria-busy', 'false');
		await composer.waitForEditorFocus();
		await composer.waitForTypeInEditor('Recheck the order');
		await composer.input.press('Enter');
		await expect.poll(async () => (await reviewTurns()).map(turn => turn.status)).toEqual(['completed', 'completed']);
		expect((await read()).thread.turns).toHaveLength(1);
	} finally { await connection.close(); }
});

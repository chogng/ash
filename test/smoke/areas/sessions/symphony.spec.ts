import type { Page } from '@playwright/test';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { expect, test as base } from '../../../automation/test.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

interface ModelFixture { readonly url: string; readonly requests: string[]; readonly held: ServerResponse[]; }
const test = base.extend<{ symphonyModel: ModelFixture; }>({
	symphonyModel: async ({ }, use) => {
		const requests: string[] = [];
		const held: ServerResponse[] = [];
		let slowCalls = 0;
		const server = createServer(async (request, response) => {
			if (request.method !== 'POST' || request.url !== '/v1/responses') { response.writeHead(404).end(); return; }
			let text = '';
			for await (const chunk of request) { text += chunk; }
			requests.push(text);
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			if (text.includes('symphony-cleanup') || (text.includes('symphony-slow') && ++slowCalls === 1)) { held.push(response); response.flushHeaders(); return; }
			response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `symphony-response-${requests.length}`, status: 'completed', output: [{ type: 'message', id: `answer-${requests.length}`, role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Symphony task finished' }] }], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } })}\n\n`);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Expected fixture model address'); }
		try { await use({ url: `http://127.0.0.1:${address.port}/v1`, requests, held }); }
		finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
	},
	backendConfiguration: async ({ symphonyModel }, use) => {
		const hookRules = ['after-create', 'before-run', 'after-run', 'before-remove'].map(name => `\n[[execPolicy.rules]]\nid = "fixture-symphony-${name}"\nselector = { kind = "source", source = "user", source_id = "user:hook:symphony-${name}" }\neffect = { kind = "allow_unsandboxed" }\njustification = "Only fixture hook scripts in isolated temporary workspaces are permitted."\n`).join('');
		await use(`schemaVersion = 10\n[agent.model]\nprovider = "custom-symphony-fixture"\nmodel = "gpt-6.1-sol"\n[connections.custom-symphony-fixture]\nprovider = "custom-symphony-fixture"\nconnection = "custom-symphony-fixture"\nbaseUrl = ${JSON.stringify(symphonyModel.url)}\n[connections.custom-symphony-fixture.custom]\nprotocol = "responses"\nname = "Symphony test model"\ncontextWindow = 272000\norder = 0\nmodel = "gpt-6.1-sol"\n${hookRules}`);
	},
});

async function importWorkflow(page: Page, path: string): Promise<void> {
	await page.getByRole('button', { name: 'Import workflow', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Import workflow', exact: true });
	await dialog.getByRole('textbox', { name: 'Workflow file' }).fill(path);
	await dialog.getByRole('button', { name: 'Import workflow', exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

async function dispatchTask(page: Page, title: string, instructions: string): Promise<void> {
	await page.getByRole('button', { name: 'New issue', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
	await dialog.getByRole('textbox', { name: 'Issue title' }).fill(title);
	await dialog.getByRole('textbox', { name: 'Issue description' }).fill(instructions);
	await dialog.getByRole('button', { name: 'Create and dispatch', exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

test('Symphony uses the built-in workflow and moves a backlog task through review and acceptance', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel, webAppServer }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const openSymphony = async (): Promise<void> => {
		await page.locator('[data-action-id="sessions.activity.more"] button').click();
		await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).click();
	};
	await openSymphony();
	const board = page.getByRole('region', { name: 'Issue board', exact: true });
	const empty = page.getByRole('region', { name: 'Board status', exact: true });
	const monitor = page.locator('.ash-symphony-monitor');
	const details = page.getByRole('region', { name: 'Issue details', exact: true });
	await expect(empty.getByText('No issues yet', { exact: true })).toBeVisible();
	await expect(board).toHaveCount(0);
	await expect(page.locator('.ash-symphony-tasks').getByRole('heading', { name: 'Built-in local workflow' })).toBeVisible();
	const newTask = empty.getByRole('button', { name: 'New issue', exact: true });
	await newTask.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
	const title = dialog.getByRole('textbox', { name: 'Issue title' });
	await expect(title).toBeFocused();
	await expect(dialog.getByText('Workflow: Built-in local workflow', { exact: true })).toBeVisible();
	const folder = dialog.getByRole('textbox', { name: 'Execution folder' });
	if (await folder.inputValue()) {
		expect(await realpath(await folder.inputValue())).toBe(await realpath(testWorkspace.directory));
	} else {
		await folder.fill(testWorkspace.directory);
	}
	await title.fill('Review the delivery');
	await dialog.getByRole('textbox', { name: 'Issue description' }).fill('Check the synthetic report');
	await expect(dialog.getByRole('button', { name: 'Add to backlog', exact: true })).toBeEnabled();
	await dialog.screenshot({ path: test.info().outputPath('symphony-new-task.png') });
	await title.press('Enter');
	await expect(dialog).toHaveCount(0);
	const filter = monitor.getByRole('searchbox', { name: 'Filter issues' });
	await filter.fill('no match');
	await expect(empty.getByText('No matching issues.')).toBeVisible();
	await expect(board).toHaveCount(0);
	await empty.getByRole('button', { name: 'Clear filter' }).click();
	await expect(filter).toBeFocused();
	await expect(filter).toHaveValue('');
	await filter.fill('no match again');
	const issues = page.getByRole('listbox', { name: 'Issues', exact: true });
	await issues.getByRole('option', { name: /Review the delivery.*Local issue/ }).click();
	await expect(filter).toHaveValue('');
	const backlogCard = board.getByRole('list', { name: 'To do', exact: true }).getByRole('button', { name: /Review the delivery/ });
	await expect(backlogCard).toContainText('Backlog');
	expect(await readdir(testWorkspace.directory)).not.toContain('WORKFLOW.md');
	expect(symphonyModel.requests).toHaveLength(0);
	await backlogCard.press('Enter');
	await expect(backlogCard).toHaveAttribute('aria-pressed', 'true');
	await expect(details).toContainText('Check the synthetic report');
	await details.getByRole('button', { name: 'Dispatch issue', exact: true }).click();
	const reviewCard = board.getByRole('list', { name: 'In review', exact: true }).getByRole('button', { name: /Review the delivery/ });
	await expect(reviewCard).toBeVisible({ timeout: 20_000 });
	await expect(details.getByRole('button', { name: 'Open conversation', exact: true })).toBeVisible();
	await expect(details.getByRole('button', { name: 'Link pull request', exact: true })).toBeVisible();
	await expect(details.getByRole('region', { name: 'Messages', exact: true })).toContainText('Symphony task finished');

	const connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
	try {
		const snapshot = await connection.client.request(APP_SERVER_METHODS['symphony/read'], {});
		const conversation = snapshot.conversations.find(item => item.title === 'Review the delivery');
		expect(snapshot.workflows.find(workflow => workflow.id === conversation?.workflowId)?.builtin).toBe(true);
		const sessionId = conversation?.sessionId;
		expect(sessionId).toBeTruthy();
		await connection.client.request(APP_SERVER_METHODS['github/session/pullRequest/attach'], {
			sessionId: sessionId!,
			reference: { repository: { host: 'github.com', owner: 'ash-fixture', name: 'delivery' }, number: 7, isArtifact: true },
		});
		await expect(details.getByRole('list', { name: 'Pull requests', exact: true })).toContainText('ash-fixture/delivery #7');
		await expect(reviewCard).toContainText('ash-fixture/delivery #7');
		const screenshot = test.info().outputPath('symphony-board.png');
		await page.locator('.ash-symphony-monitor').screenshot({ path: screenshot });
		await test.info().attach('symphony-board', { path: screenshot, contentType: 'image/png' });
	} finally { await connection.close(); }

	await details.getByRole('button', { name: /ash-fixture\/delivery #7/ }).click();
	const review = page.getByRole('tabpanel', { name: /ash-fixture\/delivery #7/ });
	await expect(review.getByRole('alert')).toContainText('Sign in to GitHub, then reload the repository.');
	await expect(review.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
	await openSymphony();
	await expect(reviewCard).toBeVisible();
	await details.getByRole('button', { name: 'Complete', exact: true }).click();
	await expect(board.getByRole('list', { name: 'Done', exact: true }).getByRole('button', { name: /Review the delivery/ })).toBeVisible();
	await expect(reviewCard).toHaveCount(0);
	await details.getByRole('button', { name: 'Open conversation', exact: true }).click();
	const transcript = page.getByRole('region', { name: 'Review the delivery', exact: true }).getByRole('log', { name: 'Chat transcript' });
	await expect(transcript.getByText('Symphony task finished', { exact: true })).toBeVisible();
});

test('Symphony offers pulling for GitHub and indexes issues by the supported sources', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench, testWorkspace }) => {
	const workflow = join(testWorkspace.directory, 'GITHUB.md');
	await writeFile(workflow, '---\ntracker:\n  kind: github\n  provider:\n    repo: ash-fixture/delivery\n---\n{{ issue.description }}\n');
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await page.locator('[data-action-id="sessions.activity.more"] button').click();
	await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).click();
	await importWorkflow(page, workflow);
	const sidebar = page.locator('.ash-symphony-tasks');
	await expect(sidebar.getByRole('heading', { name: 'GITHUB.md' })).toBeVisible();
	await expect(sidebar.getByRole('button', { name: 'Pull issues', exact: true })).toBeEnabled();
	const source = sidebar.getByRole('combobox', { name: 'Issue source' });
	await source.click();
	await expect(page.getByRole('option', { name: 'All sources', exact: true })).toBeVisible();
	await expect(page.getByRole('option', { name: 'Local', exact: true })).toBeVisible();
	await expect(page.getByRole('option', { name: 'GitHub', exact: true })).toBeVisible();
	await expect(page.getByRole('option')).toHaveCount(3);
});

test('built-in Symphony concurrently runs tasks, pauses, resumes and preserves cumulative conversation totals', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel, webAppServer }) => {
	if (webAppServer) {
		const host = await test.step('Connect fixture directory permission host', () => connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true }));
		try {
			const config = await test.step('Read fixture directory permissions', () => host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {}));
			await test.step('Grant fixture command execution', () => host.client.request(APP_SERVER_METHODS['config/directoryGrants/set'], { commandId: 'symphony-fixture-commands', expectedRevision: config.revision, path: testWorkspace.directory, permissions: ['readFiles', 'writeFiles', 'executeCommands', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository', 'mutateRepository'] }));
		} finally { await host.close(); }
	}
	const workflow = join(testWorkspace.directory, 'WORKFLOW.md');
	const workspaceRoot = join(testWorkspace.directory, 'symphony-workspaces');
	const hookLog = join(testWorkspace.directory, 'symphony-hooks.log');
	const quotedLog = `'${hookLog.replaceAll("'", "'\\''")}'`;
	await writeFile(workflow, `---\ntracker:\n  kind: local\nworkspace:\n  root: ${JSON.stringify(workspaceRoot)}\nagent:\n  max_concurrent_agents: 2\nhooks:\n  after_create: printf 'after_create\\n' >> ${quotedLog}\n  before_run: printf 'before_run\\n' >> ${quotedLog}\n  after_run: printf 'after_run\\n' >> ${quotedLog}\n  before_remove: printf 'before_remove\\n' >> ${quotedLog}\n---\n{{ issue.description }}\n`);
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	await page.locator('[data-action-id="sessions.activity.more"] button').click();
	await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).click();
	const board = () => page.getByRole('region', { name: 'Issue board', exact: true });
	const slow = () => board().getByRole('button', { name: /Slow task/ });
	const fast = () => board().getByRole('button', { name: /Fast task/ });
	await importWorkflow(page, workflow);
	await expect(page.locator('.ash-symphony-tasks').getByRole('heading', { name: 'WORKFLOW.md' })).toBeVisible();
	await dispatchTask(page, 'Slow task', 'symphony-slow');
	await expect(slow()).toContainText('Running');
	await expect.poll(() => symphonyModel.held.length).toBe(1);
	await dispatchTask(page, 'Fast task', 'symphony-fast');
	await expect(fast()).toContainText('Run finished');
	await expect(page.locator('.ash-symphony-monitor')).toContainText('15 tokens');
	await expect(fast()).toHaveAttribute('aria-pressed', 'true');
	await slow().click();
	await expect(slow()).toHaveAttribute('aria-pressed', 'true');
	await expect(fast()).toHaveAttribute('aria-pressed', 'false');
	await slow().press('ArrowRight');
	await expect(fast()).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(fast()).toHaveAttribute('aria-pressed', 'true');
	await fast().press('ArrowLeft');
	await expect(slow()).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(slow()).toHaveAttribute('aria-pressed', 'true');
	await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(slow()).toContainText('Paused');
	await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Resume', exact: true }).click();
	await expect(slow()).toContainText('Run finished');
	await expect(page.locator('.ash-symphony-messages')).toContainText('Symphony task finished');
	await expect(page.locator('.ash-symphony-monitor')).toContainText('15 tokens');
	await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Resume', exact: true }).click();
	await expect(slow()).toContainText('Run finished');
	await expect(page.locator('.ash-symphony-monitor')).toContainText('30 tokens');
	await expect(board().getByRole('list', { name: 'In review', exact: true }).getByRole('button')).toHaveCount(2);
	await slow().press('Home');
	await expect(board().getByRole('list', { name: 'In review', exact: true }).getByRole('button').first()).toBeFocused();
	await page.keyboard.press('End');
	await expect(board().getByRole('list', { name: 'In review', exact: true }).getByRole('button').last()).toBeFocused();
	await slow().click();
	const calls = symphonyModel.requests.length;
	page = await workbench.reopenAgentsWindow(application, page);
	await expect(slow()).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.ash-symphony-monitor')).toContainText('30 tokens');
	expect(symphonyModel.requests.length).toBe(calls);
	await expect(page.getByRole('button', { name: /Open dashboard|Open in VS Code|View changes|Commit/ })).toHaveCount(0);
	const beforeCleanup = await readdir(workspaceRoot);
	await dispatchTask(page, 'Cleanup task', 'symphony-cleanup');
	await expect.poll(() => symphonyModel.held.length).toBe(2);
	await expect.poll(async () => (await readdir(workspaceRoot)).length).toBe(beforeCleanup.length + 1);
	await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Complete', exact: true }).click();
	await expect(board().getByRole('list', { name: 'Done', exact: true }).getByRole('button', { name: /Cleanup task/ })).toBeVisible();
	await expect.poll(() => readdir(workspaceRoot)).toEqual(beforeCleanup);
	const events = (await readFile(hookLog, 'utf8')).trim().split('\n');
	expect(events.filter(event => event === 'after_create')).toHaveLength(3);
	expect(events.filter(event => event === 'before_run')).toHaveLength(5);
	expect(events.filter(event => event === 'after_run')).toHaveLength(5);
	expect(events.filter(event => event === 'before_remove')).toHaveLength(1);
});

test('Symphony keyboard help and controls use Chinese in the Agents Window', async ({ target, application, workbench, restartWorkbench }) => {
	await workbench.page.keyboard.press('ControlOrMeta+,');
	const settings = workbench.page.locator('.ash-settings-editor');
	await settings.locator('[data-settings-category-id="display-language"]').click();
	const language = settings.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
	await language.click(); await workbench.page.keyboard.press('End'); await workbench.page.keyboard.press('Enter');
	await expect(language).toHaveText('简体中文');
	({ application, workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await page.locator('[data-action-id="sessions.activity.more"] button').click();
	await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).click();
	const importButton = page.getByRole('button', { name: '导入工作流', exact: true });
	const newTask = page.getByRole('button', { name: '新建 Issue', exact: true });
	await expect(page.getByRole('region', { name: '看板状态' }).getByText('还没有 Issue')).toBeVisible();
	await expect(page.locator('.ash-symphony-tasks').getByRole('heading', { name: '内置本地工作流' })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('symphony-empty-zh-cn.png') });
	await newTask.click();
	const taskForm = page.getByRole('dialog', { name: '新建 Issue', exact: true });
	await expect(taskForm.getByRole('textbox', { name: '执行目录' })).toBeVisible();
	await taskForm.getByRole('button', { name: '取消', exact: true }).click();
	await expect(newTask).toBeFocused();
	await importButton.click();
	const importDialog = page.getByRole('dialog', { name: '导入工作流', exact: true });
	await expect(importDialog.getByRole('textbox', { name: '工作流文件' })).toBeFocused();
	await importDialog.getByRole('button', { name: '取消', exact: true }).click();
	await expect(importButton).toBeFocused();
	await page.keyboard.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/Symphony 在 Ash 内派发 Issue/u);
	await page.keyboard.press('Escape');
	await expect(importButton).toBeFocused();
	await page.keyboard.press('ControlOrMeta+,');
	const execution = page.locator('.ash-sessions-settings');
	await sessionsSettingsNavigation(execution).getByRole('button', { name: '环境', exact: true }).click();
	const approval = execution.getByRole('combobox', { name: '默认审批模式' });
	await expect(approval).toBeVisible(); await approval.focus(); await page.keyboard.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/执行与权限设置/u);
	await page.keyboard.press('Escape'); await expect(approval).toBeFocused();
});

test('Execution and permissions settings persist defaults, govern ordinary chats and Symphony, and edit host directory grants', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, webAppServer }) => {
	const host = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
	try {
		// Browser transport does not acquire directory permission authority.
		if (webAppServer) {
			const grants = await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
			await host.client.request(APP_SERVER_METHODS['config/directoryGrants/set'], { commandId: 'execution-fixture-workspace', expectedRevision: grants.revision, path: testWorkspace.directory, permissions: ['readFiles', 'writeFiles', 'executeCommands', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository', 'mutateRepository'] });
		}
		let page = await workbench.openAgentsWindow(target.kind, 'code');
		await page.keyboard.press('ControlOrMeta+,');
		let settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Environment', exact: true }).click();
		const approval = settings.getByRole('combobox', { name: 'Default approval mode' });
		await expect(approval).toBeEnabled();
		await approval.focus(); await page.keyboard.press('Alt+F1');
		await expect(page.getByRole('dialog', { name: 'Accessibility Help', exact: true }).getByRole('textbox')).toHaveValue(/New chats and workflows/);
		await page.keyboard.press('Escape'); await expect(approval).toBeFocused();
		await approval.click(); await page.getByRole('option', { name: 'Auto', exact: true }).click();
		const files = settings.getByRole('combobox', { name: 'Command file access' });
		await files.click(); await page.getByRole('option', { name: 'Read only', exact: true }).click();
		const network = settings.getByRole('combobox', { name: 'Command network access' });
		await network.click(); await page.getByRole('option', { name: 'Allowed', exact: true }).click();
		await settings.getByRole('button', { name: 'Save execution defaults', exact: true }).click();
		await expect(settings.getByRole('button', { name: 'Save execution defaults', exact: true })).toBeDisabled();
		expect((await host.client.request(APP_SERVER_METHODS['config/read'], {})).execution).toEqual({ approvalMode: 'auto', commandFileAccess: 'readOnly', commandNetworkAccess: 'allowed' });
		const directory = settings.getByRole('textbox', { name: 'Directory path on the App Server host' });
		if (webAppServer) {
			await expect(directory).toBeDisabled();
		} else {
			const extra = join(testWorkspace.directory, 'execution-grant');
			await mkdir(extra);
			await directory.fill(extra);
			const access = settings.getByRole('combobox', { name: 'Directory file and command permissions' });
			await access.click(); await page.getByRole('option', { name: 'Read, write and run commands', exact: true }).click();
			await settings.getByRole('button', { name: 'Save directory permissions', exact: true }).click();
			await expect(settings).toContainText('Saved capabilities: Read files');
			const grants = await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
			const canonicalExtra = await realpath(extra);
			expect(grants.entries.find(entry => entry.path === canonicalExtra)?.permissions).toContain('executeCommands');
			await settings.getByRole('button', { name: 'Revoke directory grant', exact: true }).click();
			await expect(settings.getByRole('button', { name: 'Revoke directory grant', exact: true })).toBeDisabled();
			expect((await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {})).entries.some(entry => entry.path === canonicalExtra)).toBe(false);
		}
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
		await expect(settings).toBeHidden();
		const input = page.locator(':is(.ash-sessions-chat-input,.ash-sessions-native-chat-input)').first();
		await expect(input.getByRole('button', { name: 'Permissions: Auto', exact: true })).toBeVisible();
		await page.locator('[data-action-id="sessions.activity.more"] button').click();
		await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).click();
		const workflow = join(testWorkspace.directory, 'EXECUTION.md');
		await writeFile(workflow, '---\ntracker:\n  kind: local\n---\n{{ issue.description }}\n');
		await importWorkflow(page, workflow);
		await expect(page.locator('.ash-symphony-tasks').getByRole('heading', { name: 'EXECUTION.md' })).toBeVisible();
		await dispatchTask(page, 'Execution defaults', 'execution-settings');
		await expect(page.getByRole('list', { name: 'In review', exact: true }).getByRole('button', { name: /Execution defaults/ })).toBeVisible();
		const state = await host.client.request(APP_SERVER_METHODS['symphony/read'], {});
		const conversation = state.conversations.find(item => item.title === 'Execution defaults')!;
		const catalog = await host.client.request(APP_SERVER_METHODS['session/list'], {});
		const session = catalog.sessions.find(item => item.threads.some(thread => thread.threadId === conversation.threadId))!;
		const thread = await host.client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: session.sessionId, threadId: conversation.threadId! });
		expect(thread.thread.turns.at(-1)?.approvalMode).toBe('auto');
		page = await workbench.reopenAgentsWindow(application, page);
		await expect(page.locator('.ash-symphony-tasks')).toBeVisible();
		if (target.kind === 'browser') {
			await page.locator('.ash-sessions-activity-bottom button').last().click();
			await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		} else { await page.keyboard.press('ControlOrMeta+,'); }
		settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Environment', exact: true }).click();
		await expect(settings.getByRole('combobox', { name: 'Default approval mode' })).toHaveText('Auto');
		await expect(settings.getByRole('combobox', { name: 'Command file access' })).toHaveText('Read only');
		await expect(settings.getByRole('combobox', { name: 'Command network access' })).toHaveText('Allowed');
	} finally { await host.close(); }
});

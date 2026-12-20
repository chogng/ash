import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { join } from 'node:path';
import { expect, test } from '../../../automation/test.js';
import { connectTraceAppServer } from '../sessions/traceFixture.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';

test('Agent Debug Logs Settings supports disconnected help, search and Chinese labels', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench, restartWorkbench }) => {
	let page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('execution-trace');
	let settings = page.locator('.ash-settings-editor');
	await expect(settings.locator('.ash-settings-section').getByRole('heading', { name: 'Agent Debug Logs', exact: true })).toBeVisible();
	await expect(settings.getByRole('switch', { name: 'Record detailed requests and responses' })).toBeDisabled();
	await expect(settings.getByRole('status').filter({ hasText: 'Current recording state is unavailable.' })).toBeVisible();
	const refresh = settings.getByRole('button', { name: 'Refresh', exact: true });
	await refresh.focus();
	await refresh.press('Alt+F1');
	const help = page.getByRole('dialog', { name: 'Accessibility Help', exact: true });
	await expect(help.getByRole('textbox')).toHaveValue(/restart the owning App Server/);
	await help.getByRole('textbox').press('Escape');
	await expect(refresh).toBeFocused();
	const search = settings.getByRole('searchbox', { name: 'Search settings', exact: true });
	await search.fill('requests');
	await expect(settings.getByRole('switch', { name: 'Record detailed requests and responses' })).toBeVisible();
	await search.fill('');
	await workbench.settingsEditor.selectGroup('application');
	await workbench.settingsEditor.selectCategory('display-language');
	await settings.getByRole('combobox', { name: 'Interface language', exact: true }).click();
	await page.getByRole('option', { name: '简体中文', exact: true }).click();
	({ workbench } = await restartWorkbench());
	page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('execution-trace');
	settings = page.locator('.ash-settings-editor');
	await expect(settings.locator('.ash-settings-section').getByRole('heading', { name: 'Agent 调试日志', exact: true })).toBeVisible();
	await expect(settings.getByRole('switch', { name: '记录详细请求与响应' })).toBeDisabled();
	await settings.getByRole('button', { name: '刷新', exact: true }).focus();
	await settings.getByRole('button', { name: '刷新', exact: true }).press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/重启所属 App Server 后生效/);
});

test('Agent Debug Logs recording settings persist in the IDE and stay out of the Agents window', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench, testWorkspace }) => {
	let page = workbench.page;
	// Use the same account menu in Electron and Web, including macOS.
	if (target.kind === 'electron') {
		await (async () => {
			const snapshot = await readUserSettings(page);
			const source = JSON.stringify({ ...JSON.parse(snapshot.content), 'window.menuStyle': 'custom' });
			await writeUserSettings(page, source, snapshot.revision);
		})();
	}
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('execution-trace');
	const settings = page.locator('.ash-settings-editor');
	const toggle = settings.getByRole('switch', { name: 'Record detailed requests and responses' });
	await expect(toggle).toBeEnabled();
	await expect(toggle).not.toBeChecked();
	await toggle.focus();
	await toggle.press('Space');
	const directory = join(testWorkspace.directory, 'trace-recordings');
	await settings.getByRole('textbox', { name: 'Save directory on the App Server host' }).fill(directory);
	await settings.getByRole('button', { name: 'Save recording settings' }).click();
	await expect(settings.getByRole('button', { name: 'Save recording settings' })).toBeDisabled();
	await expect(settings.getByRole('status').filter({ hasText: 'Saved settings require restarting' })).toBeVisible();
	await expect(settings.getByRole('status').filter({ hasText: 'Current backend: detailed recording is off.' })).toBeVisible();
	await page.locator('.ash-modal-editor-close').click();
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('execution-trace');
	await expect(toggle).toBeChecked();
	await expect(settings.getByRole('textbox', { name: 'Save directory on the App Server host' })).toHaveValue(directory);
	await expect(settings.getByRole('button', { name: 'Save recording settings' })).toBeDisabled();
	await page.locator('.ash-modal-editor-close').click();
	page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	const agentsSettings = page.getByRole('region', { name: 'Settings', exact: true });
	await expect(agentsSettings).toBeVisible();
	await sessionsSettingsNavigation(agentsSettings).getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Agent Debug Logs', exact: true }).click();
	await expect(agentsSettings.getByRole('searchbox', { name: 'Search conversations' })).toBeVisible();
	await expect(agentsSettings.getByText('Recording settings', { exact: true })).toHaveCount(0);
	await expect(agentsSettings.getByRole('switch', { name: 'Record detailed requests and responses', includeHidden: true })).toHaveCount(0);
	await expect(agentsSettings.getByRole('textbox', { name: 'Save directory on the App Server host', includeHidden: true })).toHaveCount(0);
});

test('Agent Debug Logs opens the selected conversation while detailed recording is off', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, testWorkspace, restartWorkbench }, testInfo) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ application, workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind);
	const connection = await connectTraceAppServer(application, page, testWorkspace.directory);
	try {
		const create = async (title: string, id: string) => {
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'trace-settings-' + id, access: 'workspace', title, agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			const thread = await connection.client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'trace-settings-thread-' + id, sessionId: session.sessionId, request: { type: 'createThread', title },
			});
			if (thread.type !== 'thread') throw new Error('Expected a conversation thread');
			return { sessionId: session.sessionId, threadId: thread.value.threadId };
		};
		const selected = await create('排查启动耗时', 'startup');
		const foreground = await create('检查项目改动', 'review');
		await page.locator(`[data-parent-section="recent"][data-row-order-id="${foreground.sessionId}"] > .ash-sessions-list-item`).click();
		await page.locator('.ash-sessions-activity-bottom button').last().click();
		await page.getByRole('menuitem', { name: '设置', exact: true }).click();
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Agent 调试日志', exact: true }).click();
		const conversation = settings.getByRole('button', { name: '查看“排查启动耗时”的 Agent 调试日志' });
		const current = settings.getByRole('button', { name: '查看“检查项目改动”的 Agent 调试日志' });
		await expect(conversation).toBeVisible();
		await expect(current).toBeVisible();
		await expect(settings.getByText('录制设置', { exact: true })).toHaveCount(0);
		await expect(settings.getByRole('button', { name: '刷新对话列表' })).toBeVisible();
		await testInfo.attach('trace-conversations', { body: await page.screenshot(), contentType: 'image/png' });
		const search = settings.getByRole('searchbox', { name: '搜索对话' });
		await search.fill('启动');
		await expect(current).toBeHidden();
		await expect(conversation).toBeVisible();
		await search.press('Escape');
		await expect(current).toBeVisible();
		await conversation.press('Enter');
		await expect(settings).toBeHidden();
		await expect(page.locator(`.ash-chat-debug-thread[data-thread-id="${selected.threadId}"]`)).toBeVisible();
		await expect(page.locator('.ash-chat-debug').getByRole('heading', { name: 'Agent 调试日志', exact: true })).toBeVisible();
		await page.getByRole('button', { name: '缓存浏览器', exact: true }).click();
		await page.getByRole('button', { name: '在设置中启用', exact: true }).click();
		const recording = page.locator('.ash-settings-editor');
		await expect(recording.locator('.ash-settings-section').getByRole('heading', { name: 'Agent 调试日志', exact: true })).toBeVisible();
		await expect(recording.getByRole('switch', { name: '记录详细请求与响应' })).toBeEnabled();
		await expect(recording.getByRole('switch', { name: '记录详细请求与响应' })).not.toBeChecked();
		await expect(settings).toBeHidden();
	} finally { await connection.close(); }
});

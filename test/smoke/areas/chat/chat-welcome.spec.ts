import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect, test } from '../../../automation/test.js';
import { Workbench } from '../../../automation/workbench.js';
import { Editor } from '../../../automation/editor.js';

for (const locale of ['en', 'zh-CN'] as const) test.describe(`IDE Welcome (${locale})`, () => {
	test.use({ electronUserSettings: { 'workbench.locale': locale } });
	const defaultAgent = 'Agent';
	const configureAgents = locale === 'en' ? 'Configure Custom Agents…' : '配置自定义智能体…';
	const plan = locale === 'en' ? 'Plan' : '计划';
	const builtInModes = locale === 'en' ? [plan, 'Debug', 'Multitask', 'Ask'] : [plan, '调试', '多任务', '询问'];

	test('uses the shared Chat composer in Welcome and the sidebar without adding a sidebar tab', { tag: ['@electron-app-server'] }, async ({ workbench }, testInfo) => {
		const page = workbench.page;
		await workbench.quickaccess.runCommand('workbench.action.chat.open');
		const sidebar = page.locator('.ash-chat-view-pane:visible');
		const sidebarChat = sidebar.locator('.ash-chat:visible');
		const tabs = page.locator('[data-part="chat-content"] .ash-chat-view-tabs:visible').getByRole('tab');
		await expect(tabs).toHaveCount(1);
		const sidebarDraft = await sidebarChat.getAttribute('data-untitled-session-id');
		expect(sidebarDraft).toBeTruthy();

		await workbench.quickaccess.runCommand('workbench.action.openAgentSessionsWelcome');
		const welcomeChat = page.locator('.ash-agent-sessions-welcome-chat .ash-chat:visible');
		const heading = locale === 'en' ? 'Build with Agent' : '与智能体一起开发';
		const addContext = locale === 'en' ? 'Add context' : '添加上下文';
		const attachMenu = page.getByRole('menu', { name: locale === 'en' ? 'Add content or context' : '添加内容或上下文', exact: true });
		for (const chat of [welcomeChat, sidebarChat]) {
			await expect(chat.locator('.ash-chat-welcome').getByRole('heading')).toHaveText(heading);
			const toolbar = chat.locator('.ash-chat-input-container .ash-chat-input-toolbars');
			const agent = toolbar.locator('.ash-chat-input-agent-action');
			await expect(agent).toHaveText(defaultAgent);
			await expect(chat.locator('.ash-chat-input-model-action')).toBeVisible();
			await expect(chat.locator('.ash-chat-input-configuration-action')).toBeHidden();

			const attach = toolbar.getByRole('button', { name: addContext, exact: true });
			await expect(chat.getByRole('button', { name: addContext, exact: true })).toHaveCount(1);
			await expect(attach).toBeVisible();
			const attachBounds = (await attach.boundingBox())!;
			const agentBounds = (await agent.boundingBox())!;
			expect(attachBounds.x + attachBounds.width).toBeLessThanOrEqual(agentBounds.x);
			expect(Math.abs(attachBounds.y - agentBounds.y)).toBeLessThan(attachBounds.height);

			await attach.press('Enter');
			await expect(attachMenu).toBeVisible();
			await expect(attach).toHaveAttribute('aria-expanded', 'true');
			await page.keyboard.press('Escape');
			await expect(attachMenu).toBeHidden();
			await expect(attach).toHaveAttribute('aria-expanded', 'false');
		}
		await expect(tabs).toHaveCount(1);
		await expect(sidebarChat).toHaveAttribute('data-untitled-session-id', sidebarDraft!);
		await expect(welcomeChat).toHaveAttribute('data-untitled-session-id', /.+/u);
		expect(await welcomeChat.getAttribute('data-untitled-session-id')).not.toBe(sidebarDraft);
		await page.screenshot({ path: testInfo.outputPath(`shared-chat-hosts-${locale}.png`) });
	});

	test('offers workspace Agents in both composers and keeps the default available', { tag: ['@electron-app-server'] }, async ({ workbench, testWorkspace }) => {
		const page = workbench.page;
		await workbench.quickaccess.runCommand('workbench.action.chat.open');
		await workbench.quickaccess.runCommand('workbench.action.openAgentSessionsWelcome');
		const welcome = page.locator('.ash-agent-sessions-welcome-chat .ash-chat:visible');
		const sidebar = page.locator('.ash-chat-view-pane:visible .ash-chat:visible');
		const agentPicker = (chat: typeof welcome) => chat.locator('.ash-chat-input-agent-action');
		await expect(agentPicker(welcome)).toHaveText(defaultAgent);
		await expect(agentPicker(sidebar)).toHaveText(defaultAgent);

		const directory = join(testWorkspace.directory, '.ash', 'agents');
		const role = join(directory, 'reviewer.md');
		await mkdir(directory, { recursive: true });
		await writeFile(role, '---\nname: reviewer\ndescription: Review a fixture\n---\n\nSummarize the changes.\n');
		const menu = page.locator('.ash-chat-input-agent-menu:visible');
		const reviewer = menu.getByText('reviewer', { exact: true });
		const expectReviewer = async (chat: typeof welcome, available: boolean): Promise<void> => {
			await expect.poll(async () => {
				await agentPicker(chat).press('Enter');
				await expect(menu.getByText(defaultAgent, { exact: true })).toBeVisible();
				const shown = await reviewer.isVisible();
				await page.keyboard.press('Escape');
				await expect(menu).toBeHidden();
				return shown;
			}).toBe(available);
		};
		await expectReviewer(welcome, true);
		await expectReviewer(sidebar, true);

		const input = new Editor(welcome);
		await input.waitForEditorFocus();
		await page.keyboard.press('Alt+F1');
		const help = page.getByRole('dialog', { name: locale === 'en' ? 'Accessibility Help' : '无障碍帮助', exact: true }).getByRole('textbox');
		await expect(help).toHaveValue(/Open Agent Picker|打开智能体选择器/u);
		await page.keyboard.press('Escape');
		await expect(input.input).toBeFocused();

		await input.input.press('ControlOrMeta+.');
		await expect(reviewer).toBeVisible();
		await reviewer.click();
		await expect(agentPicker(welcome)).toHaveText('reviewer');
		await expect(agentPicker(sidebar)).toHaveText(defaultAgent);

		await rm(role);
		await expectReviewer(sidebar, false);
		await agentPicker(welcome).press('Enter');
		await menu.getByText(defaultAgent, { exact: true }).click();
		await expect(agentPicker(welcome)).toHaveText(defaultAgent);
		await expect(input.input).toBeFocused();

		await agentPicker(welcome).press('Enter');
		await menu.getByText(configureAgents, { exact: true }).click();
		await expect(page.getByText(locale === 'en' ? 'Custom Agents' : '自定义 Agent', { exact: true })).toBeVisible();
	});

	test('opens the selected workspace with a prefilled draft', { tag: ['@electron-app-server'] }, async ({ application, workbench, testWorkspace }, testInfo) => {
		test.setTimeout(120_000);
		if (!('windows' in application)) { throw new Error('This scenario requires Electron windows'); }
		await workbench.quickaccess.runCommand('workbench.action.openWelcome');
		const emptyWindow = application.waitForEvent('window');
		await workbench.page.getByRole('button', { name: locale === 'en' ? 'Open new editor window' : '新建编辑器窗口', exact: true }).click();
		const emptyPage = await emptyWindow;
		const empty = new Workbench(emptyPage);
		await empty.waitForReady();
		const welcome = emptyPage.locator('.ash-agent-sessions-welcome:visible');
		await expect(welcome).toBeVisible();
		const chat = welcome.locator('.ash-chat:visible');
		await expect(chat.locator('.ash-chat-input-part')).toBeVisible();
		await expect(emptyPage.locator('.ash-chat-view-pane .ash-chat-input-part')).toHaveCount(0);
		await empty.quickaccess.runCommand('workbench.action.chat.open');
		const input = new Editor(chat);
		await input.waitForEditorFocus();
		await expect(chat.locator('.ash-chat-input-agent-action')).toHaveText(defaultAgent);
		await expect(emptyPage.locator('.ash-chat-view-pane:visible .ash-chat-input-agent-action:visible')).toHaveText(defaultAgent);
		await expect(chat.locator('.ash-chat-input-model-action')).toBeVisible();
		await input.input.press('ControlOrMeta+.');
		const menu = emptyPage.locator('.ash-chat-input-agent-menu:visible');
		await expect(menu.getByText(defaultAgent, { exact: true })).toBeVisible();
		await expect(menu.getByRole('menuitemradio')).toHaveText([defaultAgent, ...builtInModes]);
		await expect(menu.getByText(configureAgents, { exact: true })).toBeVisible();
		await emptyPage.screenshot({ path: testInfo.outputPath(`empty-window-agent-picker-${locale}.png`) });
		await emptyPage.keyboard.press('Escape');
		await expect(menu).toBeHidden();
		await input.waitForEditorFocus();
		await emptyPage.keyboard.press('Alt+F1');
		const help = emptyPage.getByRole('dialog', { name: locale === 'en' ? 'Accessibility Help' : '无障碍帮助', exact: true }).getByRole('textbox');
		await expect(help).toHaveValue(locale === 'en' ? /Open Model Picker/u : /在命令面板中打开模型或权限选择器/u);
		await expect(help).toHaveValue(/Open Agent Picker|打开智能体选择器/u);
		await emptyPage.keyboard.press('Escape');
		await expect(input.input).toBeFocused();
		await input.input.press('ControlOrMeta+.');
		await menu.getByRole('menuitemradio', { name: plan, exact: true }).click();
		await expect(chat.locator('.ash-chat-input-agent-action')).toHaveText(plan);
		await expect(input.input).toBeFocused();
		const draft = 'Inspect this selected project without sending yet';
		await emptyPage.keyboard.insertText(draft);
		const workspace = welcome.locator('.ash-chat-input-workspace-picker');
		await workspace.press('ArrowDown');
		const target = emptyPage.getByRole('menuitemradio', { name: basename(testWorkspace.directory), exact: true });
		await expect(target).toBeVisible();
		await emptyPage.keyboard.press('Escape');
		await expect(workspace).toBeFocused();
		await input.waitForEditorContents(text => text.replaceAll('\n', '') === draft);
		await workspace.press('ArrowDown');
		await target.click();
		await expect(workspace).toHaveText(basename(testWorkspace.directory));
		await chat.locator('.stanza-editor-input').focus();
		const destinationWindow = application.waitForEvent('window');
		await emptyPage.keyboard.press('Enter');
		const destinationPage = await destinationWindow;
		const destination = new Workbench(destinationPage);
		await destination.waitForReady();
		const destinationWelcome = destinationPage.locator('.ash-agent-sessions-welcome:visible');
		await expect(destinationWelcome).toBeVisible();
		await new Editor(destinationWelcome.locator('.ash-chat:visible')).waitForEditorContents(text => text.replaceAll('\n', '') === draft);
		await expect(destinationWelcome.locator('.ash-chat-input-agent-action')).toHaveText(plan);
		await expect(destinationWelcome.locator('.ash-chat-input-workspace-slot')).toBeHidden();
		await expect(destinationWelcome.locator('.ash-chat')).not.toHaveAttribute('data-session-id', /.+/u);
		await destinationPage.screenshot({ path: testInfo.outputPath('welcome-project-prefill.png') });
	});
});

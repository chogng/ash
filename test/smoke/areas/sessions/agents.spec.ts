import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../../automation/test.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Editor } from '../../../automation/editor.js';

test('Agent settings show model controls, role definitions and Teams together', { tag: ['@electron-app-server', '@browser-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	const definitions = join(testWorkspace.directory, '.ash', 'agents');
	await mkdir(definitions, { recursive: true });
	await writeFile(join(definitions, 'team-checker.md'), '---\nname: team-checker\ndescription: Review synthetic changes\n---\n\nInspect the synthetic result.\n');
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	await expect(page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Agents', exact: true })).toHaveCount(0);
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	const draft = 'Keep the draft while managing roles and teams';
	await new Editor(page.locator('.ash-sessions-chat-slot.active:visible')).waitForEditorFocus();
	await page.keyboard.insertText(draft);
	const openSettings = async () => {
		await new QuickAccess(page).runCommand('workbench.action.openSettings');
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Agents', exact: true }).click();
		return settings.locator('[data-settings-tree-group-id="agents.teams.group"]');
	};
	let panel = await openSettings();
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await expect(settings.getByRole('tablist')).toHaveCount(0);
	await expect(settings.getByRole('heading', { name: 'Advisor', exact: true })).toHaveCount(0);
	const modelButton = (id: string) => settings.locator('[data-settings-item-id="' + id + '"] button[aria-haspopup="menu"]');
	const advisor = modelButton('chat.advisor');
	await expect(advisor).toBeVisible();
	await expect(settings.getByRole('heading', { name: 'Conversation titles', exact: true })).toBeVisible();
	await expect(settings.getByRole('heading', { name: 'Conversation recap', exact: true })).toBeVisible();
	const autoRecap = settings.getByRole('switch', { name: 'Generate recaps automatically' });
	await expect(autoRecap).toBeVisible();
	for (const id of ['chat.threadTitle', 'chat.threadRecap']) await expect(modelButton(id)).toBeVisible();
	await settings.screenshot({ path: testInfo.outputPath('agents-settings.png') });
	await expect(advisor).toBeEnabled();
	await advisor.press('Enter');
	await expect(page.getByRole('menu')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(advisor).toBeFocused();
	const search = sessionsSettingsNavigation(settings).getByRole('searchbox', { name: 'Search settings' });
	await search.fill('@id:chat.advisor');
	await expect(page.locator('.ash-sessions-settings [data-settings-item-id="chat.advisor"]')).toBeVisible();
	await search.fill('');
	let role = page.locator('details[data-settings-tree-item-id^="agents.definitions/"]').filter({ hasText: 'team-checker' });
	await role.locator('summary').click();
	await expect(role.getByText('Inspect the synthetic result.', { exact: true })).toBeVisible();
	const retainedRole = await role.elementHandle();
	const roleId = await role.getAttribute('data-settings-tree-item-id');
	expect(roleId).toMatch(/^agents\.definitions\/[^/]+\/team-checker$/u);
	await search.fill('@id:' + roleId);
	await expect(role).toBeVisible();
	await expect(panel).toHaveCount(0);
	await search.clear();
	await panel.getByRole('button', { name: 'New Team', exact: true }).click();
	for (const [name, value] of [
		['Team name', 'Synthetic review team'],
		['Team description', 'Review synthetic changes'],
		['Lead name', 'Casey'],
		['Lead responsibility', 'Check the result'],
	] as const) {
		const input = page.getByRole('dialog', { name, exact: true }).getByRole('textbox');
		await input.fill(value);
		await input.press('Enter');
	}
	await page.getByRole('option').filter({ has: page.getByText('team-checker', { exact: true }) }).click();
	const team = panel.locator('details[data-settings-tree-item-id^="agents.teams."]').filter({ hasText: 'Synthetic review team' });
	await expect(team).toHaveAttribute('open', '');
	await expect(team.getByRole('list', { name: 'Members' })).toContainText('Casey');
	await expect(team.getByText('Restore', { exact: true })).toBeHidden();
	await team.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(team.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
	await expect(team.getByText('Archive', { exact: true })).toBeHidden();
	await team.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(team.getByRole('button', { name: 'Archive', exact: true })).toBeEnabled();
	const teamId = await team.getAttribute('data-settings-tree-item-id');
	await search.fill('@id:' + teamId);
	await expect(role).toHaveCount(0);
	await panel.getByRole('button', { name: 'View role', exact: true }).click();
	await expect(search).toBeEmpty();
	await expect(role.locator('summary')).toBeFocused();
	expect(await role.evaluate((element, previous) => element === previous, retainedRole)).toBe(true);
	await page.locator('.ash-sessions-settings').screenshot({ path: testInfo.outputPath('agents-roles.png') });
	await expect(team).toHaveAttribute('open', '');
	const post = panel.getByRole('button', { name: 'Post message', exact: true });
	await post.click();
	const message = page.getByRole('dialog', { name: 'Team message', exact: true }).getByRole('textbox');
	await message.fill('Keep this synthetic decision');
	await message.press('Enter');
	await expect(panel.getByText('Casey: Keep this synthetic decision', { exact: true })).toBeVisible();
	await post.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Use Tab to move through Custom Agents and Teams/);
	await page.keyboard.press('Escape');
	await expect(post).toBeFocused();
	await page.keyboard.press('Alt+F2');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Keep this synthetic decision/);
	await page.keyboard.press('Escape');
	await page.locator('.ash-sessions-settings').screenshot({ path: testInfo.outputPath('agents-teams.png') });
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
	await expect(page.locator('.ash-sessions-settings')).toHaveCount(0);
	page = await workbench.reopenAgentsWindow(application, page);
	await new Editor(page.locator('.ash-sessions-chat-slot.active:visible')).waitForEditorContents(text => text === draft);
	panel = await openSettings();
	await panel.locator('summary').filter({ hasText: 'Synthetic review team · 1' }).click();
	await expect(panel.getByText('Casey: Keep this synthetic decision', { exact: true })).toBeVisible();
	await panel.getByRole('button', { name: 'View role', exact: true }).click();
	role = page.locator('details[data-settings-tree-item-id^="agents.definitions/"]').filter({ hasText: 'team-checker' });
	await expect(role.locator('summary')).toBeFocused();
	await role.getByRole('button', { name: 'Edit definition', exact: true }).click();
	await expect(page.locator('[data-part="editor"]').getByRole('tabpanel', { name: 'team-checker.md', exact: true })).toBeVisible();
});

test.describe('Agents Chinese interface', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
	test('Agent settings localize management headings in the Desktop window', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		await new QuickAccess(page).runCommand('workbench.action.openSettings');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await sessionsSettingsNavigation(settings).getByRole('button', { name: '智能体', exact: true }).click();
		const panel = settings.locator('[data-settings-tree-item-id="agents.teams"]');
		await expect(settings.getByRole('heading', { name: '对话标题', exact: true })).toBeVisible();
		await expect(settings.getByRole('heading', { name: '对话回顾', exact: true })).toBeVisible();
		await settings.screenshot({ path: testInfo.outputPath('agents-settings-zh-CN.png') });
		await expect(panel.getByRole('heading', { name: '团队', exact: true })).toBeVisible();
		await expect(settings.getByRole('button', { name: '刷新定义', exact: true })).toBeEnabled();
		await expect(settings.getByRole('heading', { name: '自定义 Agent', exact: true })).toBeVisible();
		await expect(panel.getByRole('button', { name: '新建团队', exact: true })).toBeVisible();
		await panel.getByRole('button', { name: '新建团队', exact: true }).focus();
		await page.keyboard.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/按 Tab 在自定义 Agent 和团队控件之间移动/);
		await page.keyboard.press('Escape');
		await expect(panel.getByRole('button', { name: '新建团队', exact: true })).toBeFocused();
		await page.locator('.ash-sessions-settings').screenshot({ path: testInfo.outputPath('agents-zh-CN.png') });
		const quickAccess = workbench.quickaccess;
		for (const [label, id] of [['Ash Light', 'ash-light'], ['Ash Dark', 'ash-dark'], ['Ash High Contrast Dark', 'ash-high-contrast-dark'], ['Ash High Contrast Light', 'ash-high-contrast-light']] as const) {
			await quickAccess.runCommand('workbench.action.selectTheme');
			await quickAccess.select(label);
			await expect(page.locator('#app')).toHaveAttribute('data-color-theme', id);
			await expect.poll(() => panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.locator('.ash-sessions-settings').screenshot({ path: testInfo.outputPath(`agents-${id}-zh-CN.png`) });
		}
		await page.setViewportSize({ width: 620, height: 860 });
		await expect.poll(() => panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await expect(panel.getByRole('button', { name: '新建团队', exact: true })).toBeVisible();
		await page.locator('.ash-sessions-settings').screenshot({ path: testInfo.outputPath('agents-narrow-zh-CN.png') });
	});
});

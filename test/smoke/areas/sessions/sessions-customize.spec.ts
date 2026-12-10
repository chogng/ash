import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { expect, test } from '../../../automation/test.js';
import type { Locator, Page } from '@playwright/test';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';

async function useCustomMenus(page: Page): Promise<void> {
	await (async () => {
		const snapshot = await readUserSettings(page);
		const settings = JSON.parse(snapshot.content) as Record<string, unknown>;
		settings['window.menuStyle'] = 'custom';
		await writeUserSettings(page, JSON.stringify(settings), snapshot.revision);
	})();
}

async function openSettings(page: Page, label = 'Settings'): Promise<Locator> {
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await page.getByRole('menuitem', { name: label, exact: true }).click();
	const settings = page.locator('.ash-sessions-settings');
	await expect(settings).toBeVisible();
	return settings;
}

const advisorModelLabel = /^Advisor model:/u;
const solAdvisorOption = /^Sol 6\.1(?: |$)/u;

async function selectSolAdvisor(page: Page, control: Locator): Promise<void> {
	await control.click();
	await page.getByRole('menuitem', { name: solAdvisorOption }).press('ArrowRight');
	await page.getByRole('menuitemradio', { name: 'High', exact: true }).press('Enter');
	await expect(control).toHaveAccessibleName('Advisor model: Sol 6.1 High');
}

test('Settings opens Advisor and Hooks in their own categories', async ({ target, workbench }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	const workbenchPage = workbench.page;
	await workbenchPage.keyboard.press('ControlOrMeta+,');
	const workbenchSettings = workbenchPage.locator('.ash-settings-editor');
	const chatGroup = workbenchSettings.locator('[data-settings-group-id="agents"]');
	await expect(chatGroup).toHaveText('Chat');
	await chatGroup.click();
	const agentsCategory = workbenchSettings.locator('[data-settings-category-id="agents"]');
	await expect(agentsCategory).toHaveText('Agents');
	await agentsCategory.click();
	const workbenchAdvisor = workbenchSettings.getByRole('group', { name: 'Advisor', exact: true });
	const workbenchModel = workbenchAdvisor.getByRole('button', { name: advisorModelLabel });
	await expect(workbenchModel).toBeVisible();
	if (target.appServerMode === 'required') {
		await expect(workbenchModel).toBeEnabled();
		await workbenchModel.focus();
		await workbenchModel.press('Alt+F1');
		const advisorHelp = workbenchPage.getByRole('dialog', { name: 'Accessibility Help', exact: true });
		await expect(advisorHelp.getByRole('textbox')).toHaveValue(/Advisor settings[\s\S]*Inherit from chat[\s\S]*Disable/u);
		await advisorHelp.getByRole('textbox').press('Escape');
		await expect(workbenchModel).toBeFocused();
		await selectSolAdvisor(workbenchPage, workbenchModel);
	}
	await workbenchPage.locator('.ash-modal-editor-close').click();
	const page = await workbench.openAgentsWindow(target.kind);
	const failures: string[] = [];
	page.on('pageerror', error => failures.push(error.message));
	const settings = await openSettings(page);
	const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
	await expect(navigation.getByRole('button', { name: 'Personalization', exact: true })).toHaveCount(0);
	await expect(navigation.getByRole('button', { name: 'Extensions', exact: true })).toHaveCount(0);
	for (const name of ['General', 'Appearance', 'Language Models']) await expect(navigation.getByRole('button', { name, exact: true })).toBeVisible();
	await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
	const advisor = settings.getByRole('group', { name: 'Advisor', exact: true });
	const advisorModel = advisor.getByRole('button', { name: advisorModelLabel });
	await expect(advisorModel).toBeVisible();
	if (target.appServerMode === 'required') {
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Sol 6.1 High');
		await navigation.getByRole('button', { name: 'Language Models', exact: true }).click();
		const visibility = settings.getByRole('switch', { name: 'Show Sol 6.1 in model picker', exact: true });
		const modelSearch = settings.getByRole('combobox', { name: 'Search models', exact: true });
		await expect(visibility).toBeChecked();
		await expect(settings.locator('[data-settings-tree-item-id^="models.providers."]:not([data-settings-tree-item-id^="models.providers.custom-"]):has(input[type="password"])').filter({ has: page.getByRole('heading', { name: 'Meta', exact: true }) })).toBeVisible();
		await visibility.press('Space');
		await expect(visibility).not.toBeChecked();
		await expect(visibility).toBeEnabled();
		await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Sol 6.1 High');
		await advisorModel.click();
		await expect(page.getByRole('menuitem', { name: 'Sol 6.1 High', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await navigation.getByRole('button', { name: 'Language Models', exact: true }).click();
		await modelSearch.fill('Sol 6.1');
		await expect(visibility).not.toBeChecked();
		await visibility.press('Space');
		await expect(visibility).toBeChecked();
		await expect(visibility).toBeEnabled();
		await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
		await advisorModel.click();
		await page.getByRole('menuitemradio', { name: 'Disable', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Disable');
		await page.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);
		await openSettings(page);
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Agents', exact: true }).click();
		await expect(advisorModel).toBeEnabled();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Disable');
		await advisorModel.click();
		await expect(page.getByRole('menuitemradio', { name: 'Disable', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.getByRole('menuitemradio', { name: 'Inherit from chat', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Inherit from chat');
		await selectSolAdvisor(page, advisorModel);
	}
	await navigation.getByRole('button', { name: 'Hooks', exact: true }).click();
	await expect(advisor).toHaveCount(0);
	const hookSettings = settings.locator('[data-settings-tree-group-id="sessions.hooks.group"]');
	const global = page.locator('.ash-sessions-settings-toolbar').getByRole('tab', { name: 'Global', exact: true });
	await expect(global).toHaveAttribute('aria-selected', 'true');
	await expect(hookSettings.locator('[data-settings-tree-group-id^="sessions.hooks."]')).toHaveCount(33);
	await global.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: 'Accessibility Help', exact: true })).toBeVisible();
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Agent Hooks[\s\S]*Global and Code project tabs/u);
	await page.keyboard.press('Escape');
	await expect(global).toBeFocused();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App' }).click();
	await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
	await expect(settings).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Your skills', exact: true })).toBeVisible();
	const customizeNavigation = page.getByRole('navigation', { name: 'Customize', exact: true });
	await expect(customizeNavigation.getByRole('button', { name: 'Installed plugins', exact: true })).toBeVisible();
	await expect(customizeNavigation.getByRole('button', { name: 'Connections', exact: true })).toBeVisible();
	await expect(page.locator('.ash-extensions-view-container')).toHaveCount(0);
	expect(failures).toEqual([]);
});

test('Sessions Settings uses Chinese labels and localized Hooks controls', async ({ target, workbench, restartWorkbench }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	let originalPage = workbench.page;
	await originalPage.keyboard.press('ControlOrMeta+,');
	let editor = originalPage.locator('.ash-settings-editor');
	await editor.locator('[data-settings-category-id="display-language"]').click();
	const language = editor.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
	await language.click();
	await originalPage.keyboard.press('End');
	await originalPage.keyboard.press('Enter');
	await expect(language).toHaveText('简体中文');
	({ workbench } = await restartWorkbench());
	originalPage = workbench.page;
	await originalPage.keyboard.press('ControlOrMeta+,');
	editor = originalPage.locator('.ash-settings-editor');
	const chatGroup = editor.locator('[data-settings-group-id="agents"]');
	await expect(chatGroup).toHaveText('聊天');
	await chatGroup.click();
	await expect(editor.locator('[data-settings-category-id="agents"]')).toHaveText('智能体');
	await editor.locator('[data-settings-category-id="agents"]').click();
	await expect(editor.getByRole('button', { name: /^顾问模型：/u })).toBeVisible();
	await originalPage.locator('.ash-modal-editor-close').click();
	const page = await workbench.openAgentsWindow(target.kind);
	const settings = await openSettings(page, '设置');
	await sessionsSettingsNavigation(settings).getByRole('button', { name: '智能体', exact: true }).click();
	await expect(settings.getByRole('button', { name: /^顾问模型：/u })).toBeVisible();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: '钩子', exact: true }).click();
	await expect(settings.getByRole('heading', { name: '钩子', exact: true, level: 1 })).toBeVisible();
	await expect(page.locator('.ash-sessions-settings-toolbar').getByRole('tablist', { name: '配置范围' }).getByRole('tab', { name: '全局' })).toHaveAttribute('aria-selected', 'true');
	const search = settings.getByRole('searchbox', { name: '搜索事件、Hook、命令或路径' });
	await search.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/全局[\s\S]*按空格可修改该条钩子的设置/u);
	await page.keyboard.press('Escape');
	await expect(search).toBeFocused();
	await search.press('Escape');
	await expect(settings).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
	await page.getByRole('navigation', { name: '自定义', exact: true }).getByRole('button', { name: '连接', exact: true }).click();
	await page.getByRole('toolbar', { name: '自定义操作' }).getByRole('button', { name: '添加', exact: true }).press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/打开“添加”并选择“添加连接”/u);
});


test('Sessions and Workbench Settings write to the same user settings JSON', async ({ target, workbench, runningApplication }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	await workbench.page.keyboard.press('ControlOrMeta+,');
	const sharedSettings = workbench.page.locator('.ash-settings-editor');
	await expect(sharedSettings).toBeVisible();
	await expect(sharedSettings.getByRole('searchbox')).toBeFocused();
	await sharedSettings.getByRole('searchbox').fill('workbench.activityBar.badges');
	const badges = sharedSettings.locator('[data-settings-item-id="workbench.activityBar.badges"]').getByRole('switch');
	await expect(badges).toBeChecked();
	await badges.press('Space');
	await expect(badges).not.toBeChecked();
	await expect(badges).toBeEnabled();
	await workbench.page.locator('.ash-modal-editor-close').click();
	await expect(sharedSettings).toHaveCount(0);
	const page = await workbench.openAgentsWindow(target.kind);
	const settings = await openSettings(page);
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
	const followReplies = settings.locator('[data-settings-item-id="chat.autoFollowReplies"]').getByRole('switch');
	await expect(followReplies).toBeChecked();
	await followReplies.press('Space');
	await expect(followReplies).not.toBeChecked();
	await expect(followReplies).toBeEnabled();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App' }).click();
	await expect(settings).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.openSettingsJson');
	const settingsJson = page.getByRole('tabpanel', { name: 'User Settings (JSON)', exact: true });
	await new Editor(settingsJson).waitForEditorContents(source => source.includes('"workbench.activityBar.badges": false') && source.includes('"chat.autoFollowReplies": false'));
	expect(runningApplication.diagnostics.consoleErrors.filter(message => message.startsWith('Code editor contribution failed'))).toEqual([]);
	expect(runningApplication.diagnostics.errors).toEqual([]);
});

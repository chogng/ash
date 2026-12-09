import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { expect, test } from '../../../automation/test.js';
import { captureElectronMenu } from '../../../automation/menus.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';
import { Workbench } from '../../../automation/workbench.js';
import { EditorGroup } from '../../../automation/editors.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import type { Locator } from '@playwright/test';

test('Agent Window download history opens inside Settings and returns keyboard focus', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.keyboard.press('ControlOrMeta+,');
	const settings = page.locator('.ash-sessions-settings');
	await expect(settings).toBeVisible();
	const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
	await expect(navigation.getByRole('button', { name: 'Downloads', exact: true })).toHaveCount(0);
	await navigation.getByRole('button', { name: 'Browser', exact: true }).click();
	const clear = settings.getByRole('group', { name: 'Clear data', exact: true });
	await expect(clear).toContainText('Clear history, passwords, cookies and other data in the built-in browser.');
	const clearButton = clear.getByRole('button', { name: 'Clear data', exact: true });
	await expect(clearButton).toBeVisible();
	const copy = await clear.locator('.ash-configuration-setting-copy').boundingBox();
	const button = await clearButton.boundingBox();
	expect(button!.x).toBeGreaterThan(copy!.x + copy!.width);
	expect(button!.width).toBeLessThan(150);
	await expect(settings.getByRole('heading', { name: 'Downloads', exact: true })).toBeVisible();
	const location = settings.getByRole('group', { name: 'Download location', exact: true });
	await expect(location.getByRole('button', { name: 'Change', exact: true })).toBeVisible();
	const browsing = settings.getByRole('group', { name: 'Browsing history', exact: true });
	await expect(browsing.getByRole('button', { name: 'Manage', exact: true })).toBeVisible();
	const cards = settings.locator('.ash-settings-card');
	const preferences = cards.filter({ has: page.getByRole('switch', { name: 'Browser follows session', exact: true }) });
	const downloads = cards.filter({ has: page.getByRole('group', { name: 'Download location', exact: true }) });
	const trustedDomains = page.getByRole('group', { name: 'Trusted domains', exact: true });
	const domains = cards.filter({ has: trustedDomains });
	await expect(preferences.getByRole('group', { name: 'Browsing history', exact: true })).toBeVisible();
	await expect(preferences.getByRole('group', { name: 'Clear data', exact: true })).toBeVisible();
	await expect(preferences.getByRole('heading')).toHaveCount(0);
	const reference = (await preferences.boundingBox())!;
	for (const card of [preferences, downloads, domains]) {
		await expect(card).toHaveCSS('outline-style', 'solid');
		const bounds = (await card.boundingBox())!;
		expect(bounds.x).toBeCloseTo(reference.x, 0);
		expect(bounds.width).toBeCloseTo(reference.width, 0);
	}
	const referenceCopy = (await location.locator('.ash-configuration-setting-copy').boundingBox())!;
	expect(copy!.x).toBeCloseTo(referenceCopy.x, 0);
	const domainInput = trustedDomains.locator('.ash-settings-array-table-form > .ash-input-box');
	await expect(domainInput.getByRole('textbox', { name: 'Domain to trust' })).toBeVisible();
	expect((await domainInput.boundingBox())!.x).toBeCloseTo(referenceCopy.x, 0);
	expect((await trustedDomains.locator('p').first().boundingBox())!.x).toBeCloseTo(referenceCopy.x, 0);
	const dividerStyle = (row: Locator) => row.evaluate(element => getComputedStyle(element, '::before').borderTopStyle);
	expect(await dividerStyle(preferences.locator('.ash-settings-section'))).toBe('solid');
	expect(await dividerStyle(browsing)).toBe('none');
	expect(await dividerStyle(clear)).toBe('solid');
	await expect(settings.getByRole('switch', { name: 'Ask where to save each file before downloading', exact: true })).toBeVisible();
	const history = settings.getByRole('group', { name: 'Download history', exact: true }).getByRole('button', { name: 'Manage', exact: true });
	await history.focus();
	await history.press('Enter');
	const panel = page.getByRole('dialog', { name: 'Downloads', exact: true });
	await expect(panel).toBeVisible();
	const search = panel.getByRole('textbox', { name: 'Search downloads', exact: true });
	await expect(search).toBeFocused();
	await search.fill('missing synthetic download');
	await expect(panel).toContainText('No downloads');
	await search.press('Escape');
	await expect(panel).toBeHidden();
	await expect(settings).toBeVisible();
	await expect(history).toBeFocused();
	await settings.getByRole('group', { name: 'Browsing history', exact: true }).getByRole('button', { name: 'Manage', exact: true }).click();
	await expect(settings).toBeHidden();
	await expect(page.getByRole('combobox', { name: 'History', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
});

test.describe('Settings in Simplified Chinese', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
	test('Settings opens without searching and shows Hooks alongside the browser categories', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
		if (target.appServerMode === 'required') {
			const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
			try {
				for (const name of ['Ash Project', 'Pagination Project']) {
					await connection.client.request(APP_SERVER_METHODS['project/create'], {
						commandId: randomUUID(), projectId: randomUUID(), name, description: '', scope: 'code', materials: [],
					});
				}
			} finally {
				await connection.close();
			}
		}
		const page = await workbench.openAgentsWindow(target.kind);
		await page.keyboard.press('ControlOrMeta+,');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await expect(settings.getByRole('heading', { name: '通用', exact: true })).toBeFocused();
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).not.toBeFocused();
		const hooks = sessionsSettingsNavigation(settings).getByRole('button', { name: '钩子', exact: true });
		await expect(hooks.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'hook');
		await hooks.click();
		await expect(settings.locator('[data-hook-event]')).toHaveCount(33);
		if (target.appServerMode === 'required') {
			await expect(settings.getByText(/33 种事件 · 已配置 \d+ 个 Hook/u)).toBeVisible();
			const tabs = page.locator('.ash-hooks-header').getByRole('tablist');
			for (const name of ['Ash Project', 'Pagination Project']) {
				await expect(tabs.getByRole('tab', { name, exact: true })).toBeVisible();
			}
		}
		const beforeTool = settings.locator('[data-hook-event="preToolUse"]');
		const summary = beforeTool.locator('summary');
		const badge = summary.locator('.ash-count-badge');
		const trigger = summary.getByText('工具执行前', { exact: true });
		await expect(beforeTool).toHaveJSProperty('open', false);
		await expect(trigger).toBeVisible();
		await expect(summary).toHaveAccessibleDescription('工具执行前');
		const title = await summary.getByText('PreToolUse', { exact: true }).boundingBox();
		const description = await trigger.boundingBox();
		expect(description!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
		if (target.appServerMode === 'required') {
			await expect(badge).toHaveText(/^\d+$/u);
			await expect(summary).toHaveAccessibleName(/^PreToolUse · 已配置 \d+ 个$/u);
			const count = await badge.boundingBox();
			expect(count!.x).toBeGreaterThan(title!.x + title!.width);
			expect(count!.y + count!.height / 2).toBeCloseTo(title!.y + title!.height / 2, 0);
		} else {
			await expect(badge).toBeHidden();
			await expect(summary).toHaveAccessibleName('PreToolUse');
		}
		const notification = settings.locator('[data-hook-event="notification"] > summary');
		const restingBackground = await notification.evaluate(row => getComputedStyle(row).backgroundColor);
		await notification.hover();
		await expect(notification).toHaveCSS('background-color', restingBackground);
		await testInfo.attach('hooks-in-sessions-settings', { body: await page.screenshot(), contentType: 'image/png' });
		await settings.getByRole('searchbox', { name: /^搜索事件/u }).press('Tab');
		await expect(summary).toBeFocused();
		await expect(summary).toHaveCSS('outline-style', 'solid');
		await summary.press('Enter');
		await expect(beforeTool).toHaveJSProperty('open', true);
		await expect(beforeTool.getByText('工具执行前', { exact: true })).toHaveCount(1);
		await sessionsSettingsNavigation(settings).locator('[data-settings-category-id="browser"]').click();
		await expect(settings.getByRole('heading', { name: '下载', exact: true })).toBeVisible();
		await expect(settings.getByRole('heading', { name: '可信域名', exact: true })).toBeVisible();
		await expect(settings.getByRole('group', { name: '下载位置', exact: true }).getByRole('button', { name: '更改', exact: true })).toBeVisible();
		await expect(settings.getByRole('group', { name: '浏览记录', exact: true }).getByRole('button', { name: '管理', exact: true })).toBeVisible();
		const clear = settings.getByRole('group', { name: '清除数据', exact: true });
		await expect(clear).toContainText('清除内置浏览器中的历史记录、密码、Cookies 等数据。');
		const button = await clear.getByRole('button', { name: '清除数据', exact: true }).boundingBox();
		expect(button!.width).toBeLessThan(150);
		const history = settings.getByRole('group', { name: '下载记录', exact: true }).getByRole('button', { name: '管理', exact: true });
		await history.click();
		const popup = page.getByRole('dialog', { name: '下载', exact: true });
		await expect(popup.getByRole('textbox', { name: '搜索下载记录', exact: true })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(history).toBeFocused();
	});
});

test('Sessions Memory guards unsaved changes at Settings return controls', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	const quickAccess = new QuickAccess(page);
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	const memory = settings.locator('.ash-memories');
	const title = memory.getByRole('textbox', { name: 'Memory title', exact: true });
	const body = memory.getByRole('textbox', { name: 'Memory content', exact: true });
	const save = memory.getByRole('button', { name: 'Save memory', exact: true });
	const close = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true });
	const manage = memory.getByRole('button', { name: 'Manage saved memories', exact: true });
	const prompt = page.getByText('Discard unsaved memory changes?', { exact: true });
	const titlebarBack = () => page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true }).click();
	await quickAccess.runCommand('ash.memories.open');
	await manage.click();
	await memory.getByRole('button', { name: 'New memory', exact: true }).click();
	await expect(save).toBeEnabled();
	await title.fill('Synthetic saved memory');
	await body.fill('Saved content');
	await save.click();
	await expect(memory.getByText('Memory saved.', { exact: true })).toBeVisible();

	await body.fill('Unsaved edit');
	for (const dismiss of [() => body.press('Escape'), () => close.click(), titlebarBack]) {
		await dismiss();
		await expect(prompt).toBeVisible();
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(prompt).toBeHidden();
		await expect(settings).toBeVisible();
		await expect(body).toHaveValue('Unsaved edit');
	}
	await titlebarBack();
	await expect(prompt).toBeVisible();
	await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
	await expect(settings).toHaveCount(0);

	await quickAccess.runCommand('ash.memories.open');
	await manage.click();
	await memory.getByRole('button', { name: 'Synthetic saved memory', exact: true }).click();
	await expect(body).toHaveValue('Saved content');
	await close.click();
	await expect(settings).toHaveCount(0);
});

test.describe('Sessions Memory in Simplified Chinese', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
	test('Sessions Memory keeps a new draft when the localized discard prompt is cancelled', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
		await new QuickAccess(page).runCommand('ash.memories.open');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const body = settings.getByRole('textbox', { name: '记忆内容', exact: true });
		await settings.getByRole('button', { name: '管理已保存的记忆', exact: true }).click();
		await settings.getByRole('button', { name: '新建记忆', exact: true }).click();
		await expect(settings.getByRole('button', { name: '保存记忆', exact: true })).toBeEnabled();
		await body.fill('未保存的测试记忆');
		await body.press('Escape');
		const prompt = page.getByText('放弃未保存的记忆更改？', { exact: true });
		await expect(prompt).toBeVisible();
		await expect(page.getByRole('button', { name: '放弃更改', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(prompt).toBeHidden();
		await expect(body).toHaveValue('未保存的测试记忆');
		await expect(body).toBeFocused();
	});
});

test('Sessions General settings switch the interface language after restart', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench, reloadWorkbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await page.getByRole('button', { name: 'Accounts', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'General', exact: true }).click();
	const language = settings.getByRole('combobox', { name: 'Interface language', exact: true });
	await expect(language).toHaveText('English');
	await language.press('Enter');
	await page.getByRole('option', { name: '简体中文', exact: true }).click();
	await expect(page.getByText('Restart Ash to use 简体中文?', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Later', exact: true }).click();
	await expect(language).toHaveText('简体中文');

	({ workbench } = await reloadWorkbench('quit'));
	page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	const settingsItem = page.getByRole('menuitem', { name: '设置', exact: true });
	await settingsItem.click();
	await expect(page.getByRole('combobox', { name: '界面语言', exact: true })).toHaveText('简体中文');
});

test('Sessions Settings command queries reuse search and restore saved values after reopening', async ({ application, target, workbench, runningApplication }, testInfo) => {
	const settingId = 'chat.tips.enabled';
	await workbench.quickaccess.runCommand('workbench.action.openGlobalKeybindingsFile');
	const group = workbench.editors.groupAt(0);
	await group.editor.input.press('ControlOrMeta+A');
	await group.editor.input.evaluate((element, source) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', source);
		element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}, JSON.stringify([
		{ key: 'ctrl+alt+y', command: 'workbench.action.openSettings', args: settingId },
		{ key: 'ctrl+alt+u', command: 'workbench.action.openSettings', args: { query: `@id:${settingId}`, target: 3 } },
		{ key: 'ctrl+alt+i', command: 'workbench.action.openSettings', args: { query: '' } },
		{ key: 'ctrl+alt+o', command: 'workbench.action.openSettings', args: { section: 'models' } },
		{ key: 'ctrl+alt+p', command: 'workbench.action.openSettings', args: { openToSide: true, query: '@id:editor.fontSize' } },
	]));
	await group.editor.input.press('ControlOrMeta+S');
	await expect(group.tabs.filter({ hasText: 'Keyboard Shortcuts (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	let sessionsPage = await workbench.openAgentsWindow(target.kind);
	const openQuery = async (): Promise<void> => {
		const launcher = sessionsPage.locator('.ash-sessions-activity-bottom button').last();
		await expect(launcher).toBeVisible();
		await launcher.focus();
		await expect(launcher).toBeFocused();
		await sessionsPage.keyboard.press('Control+Alt+Y');
		const settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue(settingId);
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toBeFocused();
		await sessionsSettingsNavigation(settings).getByRole('searchbox').evaluate(element => element.setAttribute('data-settings-query-reuse', 'retained'));
		await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Control+Alt+U');
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveAttribute('data-settings-query-reuse', 'retained');
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue(`@id:${settingId}`);
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toBeFocused();
		await expect(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).toHaveCount(1);
	};
	await openQuery();
	let settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	const tips = (settings: Locator) => settings.locator(`[data-settings-item-id="${settingId}"]`).getByRole('switch');
	await expect(tips(settings)).toBeChecked();
	await tips(settings).press('Space');
	await expect(tips(settings)).not.toBeChecked();
	const readSaved = async (): Promise<unknown> => {
		if ('windows' in application) {
			const profile = await application.evaluate(() => process.env.ASH_HOME!);
			return JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))[settingId];
		}
		return (async () => { const snapshot = await readUserSettings(sessionsPage); return JSON.parse(snapshot.content)[settingId]; })();
	};
	await expect.poll(readSaved).toBe(false);
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Control+Alt+I');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toBeFocused();
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Control+Alt+O');
	await expect(sessionsSettingsNavigation(settings).getByRole('button', { name: 'Models', exact: true })).toHaveAttribute('aria-current', 'page');
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
	await expect(settings).toHaveCount(0);
	await openQuery();
	await expect(tips(settings)).not.toBeChecked();
	await sessionsSettingsNavigation(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).getByRole('button', { name: 'Return to App', exact: true }).click();
	sessionsPage = await workbench.reopenAgentsWindow(application, sessionsPage);
	await openQuery();
	settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await expect(tips(settings)).not.toBeChecked();
	await expect.poll(readSaved).toBe(false);
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
	await openQuery();
	await sessionsSettingsNavigation(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).getByRole('searchbox').fill('@lang:plaintext @id:editor.fontSize');
	await expect(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).toHaveCount(0);
	const sharedSettings = sessionsPage.getByRole('dialog').filter({ has: sessionsPage.locator('.ash-settings-editor') });
	await expect(sharedSettings.getByRole('searchbox')).toHaveValue('@lang:plaintext @id:editor.fontSize');
	const languageSize = sharedSettings.locator('[data-settings-item-id="editor.fontSize"]').getByRole('spinbutton');
	await languageSize.fill('24');
	await languageSize.press('Tab');
	await expect.poll(async () => JSON.parse((await readUserSettings(sessionsPage)).content)['[plaintext]']?.['editor.fontSize']).toBe(24);
	expect(JSON.parse((await readUserSettings(sessionsPage)).content)['editor.fontSize']).toBeUndefined();
	await sharedSettings.locator('.ash-modal-editor-close').click();
	await sessionsPage.locator('.ash-sessions-activity-bottom button').last().focus();
	await sessionsPage.keyboard.press('Control+Alt+P');
	const groupedSettings = sessionsPage.locator('.ash-editor-group .ash-settings-editor');
	await expect(groupedSettings).toBeVisible();
	await expect(groupedSettings.getByRole('searchbox')).toHaveValue('@id:editor.fontSize');
	await expect(groupedSettings.getByRole('searchbox')).toBeFocused();
	await expect(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).toHaveCount(0);

	await testInfo.attach('sessions-settings-query-diagnostics', { body: JSON.stringify(runningApplication.diagnostics), contentType: 'application/json' });
	expect(runningApplication.diagnostics.errors).toEqual([]);
});

test('Sessions Modified Settings refreshes after external writes, reset and window reload', async ({ application, target, workbench, runningApplication }, testInfo) => {
	const workbenchUrl = workbench.page.url();
	await workbench.quickaccess.runCommand('workbench.action.openSettingsJson');
	const group = workbench.editors.groupAt(0);
	await group.editor.input.press('ControlOrMeta+A');
	await group.editor.input.evaluate((element, source) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', source);
		element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}, '{ "window.menuStyle": "custom", "chat.disableAIFeatures": false, "workbench.activityBar.compact": true }');
	await group.editor.input.press('ControlOrMeta+S');
	await expect(group.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	let sessionsPage = await workbench.openAgentsWindow(target.kind);
	const openSettings = async (): Promise<void> => {
		await sessionsPage.locator('.ash-sessions-activity-bottom button').last().click();
		await sessionsPage.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	};
	await openSettings();
	let settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('AI @id:chat.disableAIFeatures');
	const filter = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Filter Settings', exact: true });
	const inputBounds = await sessionsSettingsNavigation(settings).getByRole('searchbox').boundingBox();
	const filterBounds = await filter.boundingBox();
	if (!inputBounds || !filterBounds) throw new Error('Settings search controls must be visible');
	expect(inputBounds.x + inputBounds.width).toBeLessThanOrEqual(filterBounds.x);
	expect(Math.abs(inputBounds.y - filterBounds.y)).toBeLessThanOrEqual(1);
	await filter.press('Enter');
	await settings.getByRole('menuitem', { name: 'Modified', exact: true }).press('Enter');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('AI @id:chat.disableAIFeatures @modified');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toBeFocused();
	const row = settings.locator('[data-settings-item-id="chat.disableAIFeatures"]');
	await expect(row.getByRole('switch')).not.toBeChecked();
	await expect(settings.locator('[data-settings-item-id="workbench.activityBar.compact"]')).toHaveCount(0);
	await expect(settings.locator('.ash-models-settings-model-row')).toHaveCount(0);
	let writer: Workbench | undefined;
	const saveExternal = async (disabledAI: boolean | undefined): Promise<void> => {
		const source = JSON.stringify({ 'window.menuStyle': 'custom', 'workbench.activityBar.compact': true, ...(disabledAI === undefined ? {} : { 'chat.disableAIFeatures': disabledAI }) });
		if ('windows' in application) {
			await (async source => {
				const current = await readUserSettings(sessionsPage);
				await writeUserSettings(sessionsPage, source, current.revision);
			})(source);
		} else {
			if (!writer) {
				const writerPage = await sessionsPage.context().newPage();
				writer = new Workbench(writerPage);
				await writerPage.goto(workbenchUrl);
				await writer.waitForReady();
				await writer.quickaccess.runCommand('workbench.action.openSettingsJson');
			}
			const writerGroup = writer.editors.groupAt(0);
			await writerGroup.editor.input.press('ControlOrMeta+A');
			await writerGroup.editor.input.evaluate((element, source) => {
				const clipboardData = new DataTransfer();
				clipboardData.setData('text/plain', source);
				element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
			}, source);
			await writerGroup.editor.input.press('ControlOrMeta+S');
			await expect(writerGroup.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
		}
	};
	try {
		await saveExternal(true);
		await expect(row.getByRole('switch')).toBeChecked();
		await saveExternal(undefined);
		await expect(row).toHaveCount(0);
		await saveExternal(false);
		await expect(row.getByRole('switch')).not.toBeChecked();
	} finally {
		if (writer) {
			await writer.quickaccess.runCommand('workbench.action.closeAllEditors');
			await expect(writer.editors.groupAt(0).tabs).toHaveCount(0);
			await writer.page.close();
		}
	}
	await row.getByRole('button', { name: /^More actions/u }).press('Enter');
	await settings.getByRole('menuitem', { name: 'Reset Setting', exact: true }).press('Enter');
	await expect(row).toHaveCount(0);
	await expect(settings.getByRole('status').filter({ hasText: 'No settings found.' })).toBeVisible();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
	await expect(settings).toHaveCount(0);
	const remaining = { 'window.menuStyle': 'custom', 'workbench.activityBar.compact': true };
	if ('windows' in application) {
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		await expect.poll(async () => JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))).toEqual(remaining);
	} else {
		await expect.poll(() => (async () => { const snapshot = await readUserSettings(sessionsPage); return JSON.parse(snapshot.content); })()).toEqual(remaining);
	}
	sessionsPage = await workbench.reopenAgentsWindow(application, sessionsPage);
	await openSettings();
	settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@modified @id:chat.disableAIFeatures');
	await expect(settings.locator('[data-settings-item-id="chat.disableAIFeatures"]')).toHaveCount(0);
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Filter Settings', exact: true }).press('Enter');
	await settings.getByRole('menuitem', { name: 'Clear Filters', exact: true }).press('Enter');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('');
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'General', exact: true }).click();
	await expect(settings.locator('[data-settings-item-id="chat.disableAIFeatures"]').getByRole('switch')).not.toBeChecked();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
	await testInfo.attach('sessions-modified-settings-diagnostics', { body: JSON.stringify(runningApplication.diagnostics), contentType: 'application/json' });
	expect(runningApplication.diagnostics.errors).toEqual([]);
});

test('Sessions setting menus copy their current registered value as JSON', async ({ application, target, workbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.openSettingsJson');
	const group = workbench.editors.groupAt(0);
	await group.editor.input.press('ControlOrMeta+A');
	await group.editor.input.evaluate((element, source) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', source);
		element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}, '{ "window.menuStyle": "custom", "chat.disableAIFeatures": true }');
	await group.editor.input.press('ControlOrMeta+S');
	await expect(group.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	const sessionsPage = await workbench.openAgentsWindow(target.kind);
	if ('windows' in application) {
		await application.evaluate(({ clipboard }) => {
			const captured = globalThis as typeof globalThis & { sessionsCopyText: string; sessionsCopyCount: number; restoreSessionsCopy(): void; };
			const write = clipboard.writeText.bind(clipboard);
			captured.sessionsCopyText = '';
			captured.sessionsCopyCount = 0;
			clipboard.writeText = async text => { captured.sessionsCopyText = text; captured.sessionsCopyCount++; await write(text); };
			captured.restoreSessionsCopy = () => { clipboard.writeText = write; };
		});
	} else {
		await sessionsPage.evaluate(() => {
			const captured = globalThis as typeof globalThis & { sessionsCopyText: string; sessionsCopyCount: number; restoreSessionsCopy(): void; };
			const write = navigator.clipboard.writeText.bind(navigator.clipboard);
			captured.sessionsCopyText = '';
			captured.sessionsCopyCount = 0;
			navigator.clipboard.writeText = async text => { captured.sessionsCopyText = text; captured.sessionsCopyCount++; };
			captured.restoreSessionsCopy = () => { navigator.clipboard.writeText = write; };
		});
	}
	try {
		const settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
		const openSettings = async (): Promise<void> => {
			const accounts = sessionsPage.locator('.ash-sessions-activity-bottom button').last();
			// The saved custom menu style also applies to the Sessions account menu.
			await accounts.click();
			await sessionsPage.getByRole('menuitem', { name: 'Settings', exact: true }).click();
			await expect(settings).toHaveCount(1);
			await expect(settings.locator('.ash-context-view')).toHaveCount(1);
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'General', exact: true }).click();
		};
		const row = settings.locator('[data-settings-item-id="chat.disableAIFeatures"]');
		const more = row.getByRole('button', { name: /^More actions/u });
		const copy = settings.getByRole('menuitem', { name: 'Copy Setting as JSON', exact: true });
		const openMenu = async (): Promise<void> => {
			await more.focus();
			await more.press('Enter');
			await sessionsPage.keyboard.press('End');
			await expect(settings.getByRole('menuitem', { name: 'Edit in settings.json', exact: true })).toBeFocused();
			await sessionsPage.keyboard.press('ArrowUp');
			await expect(copy).toBeFocused();
		};
		const read = 'windows' in application
			? () => application.evaluate(() => {
				const captured = globalThis as typeof globalThis & { sessionsCopyText: string; sessionsCopyCount: number; };
				return { text: captured.sessionsCopyText, count: captured.sessionsCopyCount };
			})
			: () => sessionsPage.evaluate(() => {
				const captured = globalThis as typeof globalThis & { sessionsCopyText: string; sessionsCopyCount: number; };
				return { text: captured.sessionsCopyText, count: captured.sessionsCopyCount };
			});
		await openSettings();
		await expect(row.getByRole('switch')).toBeChecked();
		await expect(row).toHaveClass(/is-configured/u);
		await expect(row).toHaveAccessibleDescription('Configured in local user settings.');
		const marker = row.locator('.ash-settings-configured-marker');
		await expect(marker).toBeVisible();
		await expect(marker).not.toHaveAttribute('tabindex');
		await marker.hover();
		await expect(settings.getByRole('tooltip')).toHaveText('Configured in local user settings.');
		await sessionsPage.keyboard.press('Escape');
		await expect(settings.getByRole('tooltip')).toHaveCount(0);
		await expect(settings).toBeVisible();
		await openMenu();
		await copy.press('Enter');
		await expect(copy).toHaveCount(0);
		await expect(more).toBeFocused();
		await expect.poll(read).toEqual({ text: '"chat.disableAIFeatures": true', count: 1 });
		await openMenu();
		await sessionsPage.keyboard.press('Escape');
		await expect(copy).toHaveCount(0);
		await expect(more).toBeFocused();
		await expect(settings).toBeVisible();
		await openMenu();
		// Leave Settings while a setting menu is open.
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
		await expect(settings).toHaveCount(0);
		await expect(sessionsPage.locator('.ash-context-view-menu')).toHaveCount(0);
		await expect.poll(read).toEqual({ text: '"chat.disableAIFeatures": true', count: 1 });
		await openSettings();
		await expect(row.getByRole('switch')).toBeChecked();
		await openMenu();
		await copy.press('Enter');
		await expect(more).toBeFocused();
		await expect.poll(read).toEqual({ text: '"chat.disableAIFeatures": true', count: 2 });
		await marker.hover();
		await expect(settings.getByRole('tooltip')).toBeVisible();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
		await expect(settings).toHaveCount(0);
		await expect(sessionsPage.locator('.ash-context-view-menu')).toHaveCount(0);
		await expect(sessionsPage.getByRole('tooltip').filter({ hasText: 'Configured in local user settings.' })).toHaveCount(0);
		await expect(sessionsPage.locator('.ash-sessions-activity-bottom button').last()).toBeFocused();
	} finally {
		if ('windows' in application) {
			await application.evaluate(() => { (globalThis as typeof globalThis & { restoreSessionsCopy(): void; }).restoreSessionsCopy(); });
		} else {
			await sessionsPage.evaluate(() => { (globalThis as typeof globalThis & { restoreSessionsCopy(): void; }).restoreSessionsCopy(); });
		}
	}
});

test('Workbench and Sessions keep one settings document across edits and window restarts', async ({ application, target, workbench }) => {
	const source = JSON.stringify({
		'window.title': 'Shared settings test',
		'workbench.sideBar.location': 'right',
		'workbench.activityBar.compact': true,
		'workbench.layoutStyle': 'modern',
		'sessions.layoutStyle': 'flat',
		'chat.disableAIFeatures': false,
	}, null, '\t');
	await workbench.quickaccess.runCommand('workbench.action.openSettingsJson');
	const group = workbench.editors.groupAt(0);
	await expect(group.editor.input).toBeFocused();
	await group.editor.input.press('ControlOrMeta+A');
	await group.editor.input.evaluate((element, text) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', text);
		element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}, source);
	await group.editor.waitForEditorContents(contents => JSON.stringify(JSON.parse(contents)) === JSON.stringify(JSON.parse(source)));
	await workbench.quickaccess.runCommand('workbench.action.files.save');
	await expect(group.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	await expect(workbench.page.locator('[data-part="sidebar"]')).toHaveClass(/sidebar-right/u);
	await expect(workbench.element).toHaveAttribute('data-layout-style', 'modern');

	let sessionsPage = await workbench.openAgentsWindow(target.kind);
	await expect(sessionsPage.locator('.ash-sessions-window')).toHaveAttribute('data-layout-style', 'flat');
	await expect(sessionsPage.locator('.ash-sessions-activity-content')).not.toHaveClass(/compact/u);
	await expect(sessionsPage.locator('[data-part="sidebar"]')).not.toHaveClass(/sidebar-right/u);
	const accounts = sessionsPage.locator('.ash-sessions-activity-bottom button').last();
	if ('windows' in application && process.platform === 'darwin') {
		await captureElectronMenu(application, () => accounts.click(), { label: 'Settings' });
	} else {
		await accounts.click();
		await sessionsPage.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	}
	const settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
	await settings.locator('[data-configuration-key="sessions.layoutStyle"]').getByRole('combobox').click();
	await sessionsPage.getByRole('option', { name: 'Modern', exact: true }).click();
	await sessionsPage.keyboard.press('Escape');
	await expect(settings).toBeHidden();
	await expect(sessionsPage.locator('.ash-sessions-window')).toHaveAttribute('data-layout-style', 'modern');
	sessionsPage = await workbench.reopenAgentsWindow(application, sessionsPage);
	await expect(sessionsPage.locator('.ash-sessions-window')).toHaveAttribute('data-layout-style', 'modern');

	if (target.kind === 'browser') {
		await sessionsPage.locator('.ash-sessions-activity-bottom button').last().click();
		await sessionsPage.getByRole('menuitem', { name: 'Return to Workbench', exact: true }).click();
		await workbench.waitForReady();
	}
	await workbench.quickaccess.runCommand('workbench.action.openSettingsJson');
	await expect(group.editor.element).toBeVisible();
	await expect.poll(async () => {
		const contents = (await group.editor.lines.allTextContents()).join('\n').replace(/\u00a0/g, ' ');
		if (contents.trim().length === 0) return undefined;
		return JSON.parse(contents);
	}).toEqual({
		'window.title': 'Shared settings test',
		'workbench.sideBar.location': 'right',
		'workbench.activityBar.compact': true,
		'workbench.layoutStyle': 'modern',
		'chat.disableAIFeatures': false,
	});
	await expect(workbench.page.locator('[data-part="sidebar"]')).toHaveClass(/sidebar-right/u);
});


test('Sessions shared shortcut editor retains the profile after reopening', async ({ application, target, workbench, runningApplication }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const openPreferences = async (): Promise<void> => {
		const shortcuts = page.getByRole('dialog', { name: 'Keyboard Shortcuts', exact: true });
		await shortcuts.getByRole('toolbar', { name: 'Close Keyboard Shortcuts', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.openSettings');
		await expect(page.getByRole('region', { name: 'Settings', exact: true })).toBeVisible();
	};
	const openShortcuts = async (): Promise<void> => {
		await new QuickAccess(page).runCommand('workbench.action.openKeyboardShortcuts');
		await expect(page.locator('.ash-keybindings-editor')).toBeVisible();
	};
	await openShortcuts();
	await expect(page.getByRole('toolbar', { name: 'Workspace mode' }).getByRole('button', { name: 'Chat / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
	let shortcuts = page.locator('.ash-keybindings-editor');
	await shortcuts.getByRole('searchbox').fill('workbench.action.openSettings');
	const userRows = () => shortcuts.locator('.ash-keybindings-row').filter({ has: page.locator('.ash-keybindings-source', { hasText: /^User$/u }) });
	const defaultRow = shortcuts.locator('.ash-keybindings-row').filter({ has: page.locator('.ash-keybindings-source', { hasText: /^System$/u }) }).filter({ has: page.locator('.ash-keybindings-command-id', { hasText: /^workbench\.action\.openSettings$/u }) });
	const addShortcut = defaultRow.getByRole('button', { name: /^Edit keybinding for /u });
	await addShortcut.click();
	const recorder = shortcuts.getByRole('textbox', { name: 'Record keybinding', exact: true });
	await expect(recorder).toBeFocused();
	await recorder.press('Control+Alt+Y');
	await recorder.press('Escape');
	await expect(recorder).toHaveValue('');
	await recorder.press('Escape');
	await expect(shortcuts.locator('.ash-keybindings-recorder')).toBeHidden();
	await expect(userRows()).toHaveCount(0);
	await expect(addShortcut).toBeFocused();
	await addShortcut.click();
	await recorder.press('Control+Alt+Y');
	await recorder.press('Enter');
	await expect(shortcuts.locator('.ash-keybindings-recorder')).toBeHidden();
	await expect(userRows()).toHaveCount(1);
	await openPreferences();
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('compact');
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Escape');
	await expect(settings).toBeVisible();
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('');
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Escape');
	await expect(settings).toHaveCount(0);
	await page.getByRole('button', { name: 'Accounts', exact: true }).focus();
	await page.keyboard.press('Control+Alt+Y');
	await expect(settings).toBeVisible();
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Escape');
	page = await workbench.reopenAgentsWindow(application, page);
	await openShortcuts();
	shortcuts = page.locator('.ash-keybindings-editor');
	await shortcuts.getByRole('searchbox').fill('workbench.action.openSettings');
	const userRow = userRows();
	await expect(userRow).toHaveCount(1);
	await expect(userRow.locator('.ash-keybindings-key')).toHaveText(/Y/u);
	await userRow.getByRole('button', { name: /^Remove keybinding for /u }).click();
	await expect(userRows()).toHaveCount(0);
	await page.getByRole('dialog', { name: 'Keyboard Shortcuts', exact: true })
		.getByRole('button', { name: 'Open Keyboard Shortcuts (JSON)', exact: true }).click();
	const title = 'Keyboard Shortcuts (JSON)';
	await expect(page.getByRole('tab', { name: title, exact: true })).toBeVisible();
	const editor = new Editor(page.getByRole('tabpanel', { name: title, exact: true }));
	await editor.waitForEditorContents(source => source.replace(/\s/gu, '') === '[]');
	expect(runningApplication.diagnostics.consoleErrors.filter(message => message.startsWith('Code editor contribution failed'))).toEqual([]);
	await testInfo.attach('sessions-preferences-shortcuts-diagnostics', { body: JSON.stringify(runningApplication.diagnostics), contentType: 'application/json' });
	expect(runningApplication.diagnostics.errors).toEqual([]);
});

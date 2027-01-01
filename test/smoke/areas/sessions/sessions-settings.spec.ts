import { release } from 'node:os';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { expect, test } from '../../../automation/test.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';
import { Workbench } from '../../../automation/workbench.js';
import { EditorGroup } from '../../../automation/editors.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { DEVELOPMENT_DIR_PERMISSIONS } from '../../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { DEFAULT_CUSTOM_TITLEBAR_HEIGHT, getMacOSWindowControlsPosition } from '../../../../src/ash/platform/window/common/window.js';
import type { ElectronApplication, Locator, Page } from '@playwright/test';

async function verifyMacSidebar(application: ElectronApplication, page: Page, otherPage: Page): Promise<void> {
	const agent = await application.browserWindow(page);
	const other = await application.browserWindow(otherPage);
	const expectedButton = getMacOSWindowControlsPosition(
		44,
		release(),
		getMacOSWindowControlsPosition(DEFAULT_CUSTOM_TITLEBAR_HEIGHT, release())?.x,
	)!;
	try {
		// Check the actual AppKit item and traffic light frames. Chromium focus and Electron's
		// cached getWindowButtonPosition() cannot detect NSThemeFrame titlebar teardown.
		const nativeState = () => agent.evaluate(window => {
			const require = process.getBuiltinModule('module')!.createRequire(process.cwd() + '/package.json');
			const koffi = require('koffi') as typeof import('koffi');
			const library = koffi.load('/usr/lib/libobjc.A.dylib');
			const selector = library.func('void *sel_registerName(const char *)');
			const getClass = library.func('void *objc_getClass(const char *)');
			const className = library.func('const char *object_getClassName(void *)');
			const object = library.func('void *objc_msgSend(void *, void *)');
			const objectAtIndex = library.func('void *objc_msgSend(void *, void *, long)');
			const isKindOf = library.func('bool objc_msgSend(void *, void *, void *)');
			const boolean = library.func('bool objc_msgSend(void *, void *)');
			const integer = library.func('long objc_msgSend(void *, void *)');
			const point = koffi.struct({ x: 'double', y: 'double' });
			const rect = koffi.struct({ x: 'double', y: 'double', width: 'double', height: 'double' });
			const hitTest = library.func('objc_msgSend', 'void *', ['void *', 'void *', point]);
			const readRect = library.func('objc_msgSend', rect, ['void *', 'void *']);
			const convertRect = library.func('objc_msgSend', rect, ['void *', 'void *', rect, 'void *']);
			const content = window.getNativeWindowHandle().readBigUInt64LE();
			const native = object(content, selector('window'));
			const frame = object(content, selector('superview'));
			const host = object(object(content, selector('subviews')), selector('firstObject'));
			const backing = host && object(object(host, selector('subviews')), selector('firstObject'));
			const controller = backing && object(backing, selector('nextResponder'));
			const split = controller && isKindOf(controller, selector('isKindOfClass:'), getClass('NSSplitViewController'));
			const item = split && object(object(controller, selector('splitViewItems')), selector('firstObject'));
			const windowFrame = readRect(native, selector('frame'));
			const closeButton = objectAtIndex(native, selector('standardWindowButton:'), 0);
			const buttonSuperview = closeButton && object(closeButton, selector('superview'));
			const buttonInWindow = buttonSuperview && convertRect(buttonSuperview, selector('convertRect:toView:'), readRect(closeButton, selector('frame')), null);
			return {
				main: boolean(native, selector('isMainWindow')),
				key: boolean(native, selector('isKeyWindow')),
				sidebar: !!item && integer(item, selector('behavior')) === 1, // NSSplitViewItemBehaviorSidebar
				sidebarTarget: hitTest(frame, selector('hitTest:'), { x: 80, y: 120 }),
				titlebarSuperview: buttonSuperview ? className(buttonSuperview) : undefined,
				closeButton: buttonInWindow ? {
					x: Math.round(buttonInWindow.x),
					y: Math.round(windowFrame.height - (buttonInWindow.y + buttonInWindow.height)),
				} : undefined,
			};
		});
		const expectedChrome = { sidebar: true, titlebarSuperview: 'NSTitlebarView', closeButton: expectedButton };
		for (const active of [true, false, true]) {
			await application.evaluate(({ app }) => app.focus({ steal: true }));
			await (active ? agent : other).evaluate(window => { window.show(); window.focus(); });
			await expect.poll(nativeState).toMatchObject({ main: active, key: active, ...expectedChrome });
		}
		// DOM visibility cannot detect an AppKit view covering the renderer.
		const { sidebarTarget } = await nativeState();
		expect(sidebarTarget).toBeTruthy();
		const width = await page.evaluate(() => innerWidth);
		try {
			await agent.evaluate(window => window.webContents.openDevTools({ mode: 'right', activate: false }));
			await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(width);
			await expect.poll(nativeState).toMatchObject({ ...expectedChrome, sidebarTarget });
		} finally {
			await agent.evaluate(window => window.webContents.closeDevTools());
		}
		await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
		await expect.poll(nativeState).toMatchObject({ ...expectedChrome, sidebarTarget });
	} finally {
		await agent.dispose();
		await other.dispose();
	}
}

test.describe('Agent Window sidebar', () => {
	test.use({
		electronWindowMode: process.platform === 'darwin' ? 'active' : undefined,
		electronUserSettings: { 'workbench.reduceTransparency': 'off' },
	});
	test('applies native sidebar material only while docked', { tag: ['@electron-ui', '@darwin', '@win32'] }, async ({ application, target, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const [major, , build] = (await application.evaluate(() => process.getSystemVersion())).split('.').map(Number);
		test.skip(process.platform === 'win32' && build < 22621, 'Mica requires Windows 11 22H2');
		const material = process.platform === 'win32' ? 'mica' : major >= 26 ? 'appkit-sidebar' : 'sidebar-vibrancy';
		const page = await workbench.openAgentsWindow(target.kind);
		const root = page.locator('html');
		const sidebar = page.locator('[data-window-material-sidebar] > [data-part="sidebar"]');
		const toggle = page.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		const changeSetting = async (page: Page, enabled: boolean) => {
			await page.keyboard.press('ControlOrMeta+,');
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const navigation = sessionsSettingsNavigation(settings);
			await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
			const control = settings.getByRole('switch', { name: 'Translucent sidebar', exact: true });
			await expect(control).toHaveAttribute('aria-checked', String(!enabled));
			await control.press('Space');
			await expect(control).toHaveAttribute('aria-checked', String(enabled));
			await sessionsSettingsCloseButton(settings).click();
			await expect(settings).toBeHidden();
		};
		await changeSetting(page, true);
		await expect(root).toHaveAttribute('data-window-material', material);
		await expect(page.locator('#app')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(sidebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(workbench.page.locator('html')).not.toHaveAttribute('data-window-material');
		if (material === 'appkit-sidebar') await verifyMacSidebar(application, page, workbench.page);
		await toggle.click();
		await expect(root).not.toHaveAttribute('data-window-material');
		await toggle.click();
		await expect(root).toHaveAttribute('data-window-material', material);
		const reopened = await workbench.reopenAgentsWindow(application, page);
		await expect(reopened.locator('html')).toHaveAttribute('data-window-material', material);
		await changeSetting(reopened, false);
		await expect(reopened.locator('html')).not.toHaveAttribute('data-window-material');
		await expect(reopened.locator('[data-part="sidebar"]')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});
});

test('Settings stays above the Agent Window and dismisses from the titlebar backdrop', { tag: ['@electron-ui'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
	const root = page.locator('.ash-workbench');
	const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
	await accounts.click();
	await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	await expect(dialog).toBeVisible();
	await expect(root).toHaveClass(/window-drag-suspended/u);
	await expect(sessionsSettingsNavigation(settings).getByRole('button', { name: 'Profile', exact: true })).toHaveAttribute('aria-current', 'page');
	await expect(settings.getByRole('heading', { name: 'Profile', exact: true, level: 1 })).toBeFocused();
	await expect(dialog).toHaveCSS('transform', 'none');
	await page.mouse.move(0, 0);
	await page.screenshot({ path: testInfo.outputPath('settings-profile.png'), scale: 'css' });
	const bounds = (await dialog.boundingBox())!;
	await page.mouse.click(bounds.x + bounds.width / 2, bounds.y / 2);
	await expect(dialog).toBeHidden();
	await expect(root).not.toHaveClass(/window-drag-suspended/u);
	await expect(accounts).toBeFocused();
});

test('Agent Window footer visibility survives restart across Chat and Code', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench, runningApplication }) => {
	const chat = await workbench.openAgentsWindow(target.kind, 'chat');
	const footer = chat.locator('.ash-sessions-sidebar-footer');
	await footer.getByRole('button', { name: 'Accounts', exact: true }).press('Shift+F10');
	await chat.getByRole('menuitemcheckbox', { name: 'Accounts', exact: true }).click();
	await expect(footer).toBeHidden();

	({ workbench } = await runningApplication.reload('quit'));
	const code = await workbench.openAgentsWindow(target.kind, 'code');
	const restored = code.locator('.ash-sessions-sidebar-footer');
	await expect(restored).toBeAttached();
	await expect(restored).toBeHidden();
	await code.locator('.ash-sessions-navigation').getByRole('button', { name: 'Search', exact: true }).press('Shift+F10');
	await code.getByRole('menuitemcheckbox', { name: 'Accounts', exact: true }).click();
	await expect(restored.getByRole('button', { name: 'Accounts', exact: true })).toBeVisible();
});

test('Agent Window download history opens from Browser settings and returns keyboard focus', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.keyboard.press('ControlOrMeta+,');
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await expect(settings).toBeVisible();
	const navigation = sessionsSettingsNavigation(settings);
	await expect(navigation.getByRole('button', { name: 'Downloads', exact: true })).toHaveCount(0);
	await navigation.getByRole('button', { name: 'Browser', exact: true }).click();
	await expect(settings.locator('[data-configuration-key="workbench.browser.askBeforeDownload"]')).toBeVisible();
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
	const preferences = cards.filter({ has: page.getByRole('group', { name: 'Browsing history', exact: true }) });
	const downloads = cards.filter({ has: page.getByRole('group', { name: 'Download location', exact: true }) });
	await expect(preferences.getByRole('group', { name: 'Clear data', exact: true })).toBeVisible();
	await expect(preferences.getByRole('heading')).toHaveCount(0);
	const reference = (await preferences.boundingBox())!;
	for (const card of [preferences, downloads]) {
		await expect(card).toHaveCSS('outline-style', 'none');
		const bounds = (await card.boundingBox())!;
		expect(bounds.x).toBeCloseTo(reference.x, 0);
		expect(bounds.width).toBeCloseTo(reference.width, 0);
	}
	const referenceCopy = (await location.locator('.ash-configuration-setting-copy').boundingBox())!;
	expect(copy!.x).toBeCloseTo(referenceCopy.x, 0);
	const dividerStyle = (row: Locator) => row.evaluate(element => getComputedStyle(element, '::before').borderTopStyle);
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
	test('Desktop snapshot settings keep the background toggle in Desktop app and the shared shortcut in Keyboard Shortcuts', { tag: ['@electron-ui'] }, async ({ application, target, workbench }, testInfo) => {
		if (!('browserWindow' in application)) throw new Error('Expected Electron');
		const profile = await application.evaluate(() => process.env.ASH_HOME);
		if (!profile) throw new Error('Test profile missing');
		const page = await workbench.openAgentsWindow(target.kind);
		await page.keyboard.press('ControlOrMeta+,');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const tools = navigation.getByRole('group', { name: '工具', exact: true });
		await tools.getByRole('button', { name: '电脑操控', exact: true }).click();
		const access = settings.getByRole('combobox', { name: '窗口访问权限' });
		if (process.platform === 'win32' && process.arch === 'x64') {
			await expect(access).toHaveText('查看与操作');
			await access.click();
			await page.getByRole('option', { name: '仅查看', exact: true }).click();
			await expect.poll(async () => JSON.parse((await readUserSettings(page)).content)['chat.computerUse.access']).toBe('view');
		} else {
			await expect(settings.getByText('此设备暂不支持电脑操控', { exact: true })).toBeVisible();
			await expect(access).toHaveCount(0);
		}
		await expect(settings.getByRole('heading', { name: '电脑操控', exact: true })).toHaveCount(1);
		await settings.getByRole('button', { name: '打开快照设置', exact: true }).click();
		await expect(navigation.getByRole('button', { name: '快照', exact: true })).toHaveCount(0);
		const general = navigation.getByRole('button', { name: '桌面应用', exact: true });
		await expect(general).toHaveAttribute('aria-current', 'page');
		const background = settings.getByRole('switch', { name: '在任意应用中快速快照', exact: true });
		await expect(background).toBeFocused();
		await expect(background).toBeChecked();
		await background.press('Space');
		await expect.poll(async () => JSON.parse((await readUserSettings(page)).content)['screenshot.globalShortcut']).toBe(false);
		await navigation.getByRole('searchbox').fill('@id:screenshot.globalShortcut');
		await expect(background).not.toBeChecked();
		await navigation.getByRole('button', { name: '外观', exact: true }).click();
		await general.click();
		await expect(background).not.toBeChecked();
		await expect(settings.getByRole('button', { name: '修改快捷键', exact: true })).toHaveCount(0);
		await settings.screenshot({ path: testInfo.outputPath('screenshot-settings.png') });

		await settings.getByRole('button', { name: '管理快捷键', exact: true }).click();
		const row = settings.locator('.ash-settings-shortcut-row').filter({ hasText: '屏幕快照' });
		const defaults = process.platform === 'darwin' ? ['⌃', '⌘', 'A'] : ['Ctrl', 'Alt', 'S'];
		await expect(row.locator('kbd')).toHaveText(defaults);
		const edit = row.getByRole('button', { name: /编辑“屏幕快照”的快捷键/ });
		const reset = row.getByRole('button', { name: /重置“屏幕快照”的快捷键/ });
		await row.hover();
		await edit.click();
		const recording = page.getByRole('dialog', { name: '编辑“屏幕快照”的快捷键', exact: true });
		await recording.getByRole('textbox').press('Control+Shift+b');
		await page.keyboard.press('Enter');
		await expect(row.locator('kbd').last()).toHaveText('B');
		const readBindings = async () => JSON.parse(await readFile(join(profile, 'keybindings.json'), 'utf8'));
		expect(await readBindings()).toEqual([
			{ command: 'workbench.action.screenshot.capture', key: expect.any(String) },
			{ command: '-workbench.action.screenshot.capture', key: expect.any(String) },
		]);
		await row.hover();
		await reset.click();
		await expect(row.locator('kbd')).toHaveText(defaults);
		await edit.press('Shift+F10');
		await page.getByRole('menuitem', { name: '移除', exact: true }).click();
		await expect(edit).toHaveAccessibleName(/未绑定/);
		await row.hover();
		await reset.click();
		await expect(row.locator('kbd')).toHaveText(defaults);
		expect(await readBindings()).toEqual([]);
	});

	test('Settings combines Git preferences and instructions and contains the model catalog', { tag: ['@electron-ui'] }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await page.keyboard.press('ControlOrMeta+,');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: '桌面应用', exact: true }).click();
		await settings.getByRole('button', { name: '管理存储', exact: true }).click();
		const projectFiles = settings.locator('[data-settings-tree-item-id="sessions.projects.localFilesLocation"]');
		await expect(projectFiles).toHaveCount(1);
		await expect(projectFiles.getByRole('button', { name: '更改项目文件副本目录', exact: true })).toBeVisible();
		await navigation.getByRole('button', { name: 'Git', exact: true }).click();
		await expect(settings.getByRole('textbox', { name: '提交指令', exact: true })).toBeVisible();
		await expect(settings.getByRole('textbox', { name: 'Pull Request 指令', exact: true })).toBeVisible();
		await expect(navigation.getByRole('button', { name: '钩子', exact: true })).toBeVisible();
		await expect(navigation.getByRole('button', { name: '管理', exact: true })).toHaveCount(0);
		const search = navigation.getByRole('searchbox');
		await search.fill('提交指令');
		await expect(settings.getByRole('textbox', { name: '提交指令', exact: true })).toBeVisible();
		await search.fill('审阅评论样式');
		await expect(settings.getByRole('combobox', { name: '审阅评论样式', exact: true })).toBeVisible();
		await search.press('Escape');
		await expect(settings.getByRole('heading', { name: 'Git', exact: true, level: 1 })).toBeVisible();
		await navigation.getByRole('button', { name: '你的 Ash', exact: true }).click();
		const codeDefaults = settings.getByRole('button', { name: '管理 Code 会话默认值', exact: true });
		await codeDefaults.click();
		const defaultsDialog = page.getByRole('dialog', { name: 'Code 会话默认值', exact: true });
		await expect(defaultsDialog.getByRole('button', { name: /^个人默认模型：/u })).toHaveAttribute('aria-haspopup', 'menu');
		await defaultsDialog.getByRole('button', { name: '取消', exact: true }).click();
		await expect(codeDefaults).toBeFocused();
		const models = navigation.getByRole('group', { name: '助手', exact: true }).getByRole('button', { name: '模型', exact: true });
		await models.press('Enter');
		await expect(models).toHaveAttribute('aria-current', 'page');
		await expect(settings.getByRole('heading', { name: '模型', exact: true, level: 1 })).toHaveCount(0);
		const catalog = settings.locator('.ash-chat-models-catalog');
		await expect(catalog.locator(':scope > .ash-settings-card')).toHaveCSS('outline-style', 'none');
		await expect(catalog.locator('.ash-chat-models-list')).toHaveCSS('outline-style', 'none');
		const providerTabs = page.getByRole('tablist', { name: '模型供应商', exact: true });
		await expect(providerTabs).toHaveCount(0);
		await expect(page.getByRole('button', { name: '测试模型', exact: true })).toBeVisible();
		await search.fill('Sol');
		await expect(search).toHaveValue('Sol');
		await expect(providerTabs).toHaveCount(0);
		await search.press('Escape');
		await expect(search).toHaveValue('');
		await expect(providerTabs).toHaveCount(0);
		await expect(page.getByRole('button', { name: '测试模型', exact: true })).toBeVisible();
		await expect(models).toHaveAttribute('aria-current', 'page');
		await navigation.getByRole('button', { name: '桌面应用', exact: true }).click();
		await expect(catalog).toHaveCount(0);
		await new QuickAccess(page).runCommand('workbench.action.chat.manage');
		await expect(models).toHaveAttribute('aria-current', 'page');
		await expect(settings).toBeFocused();
	});

	test('Built-in Hooks start disabled on a fresh profile and save only their enablement', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }) => {
		if (!('evaluate' in application)) throw new Error('Expected Electron');
		const profile = await application.evaluate(() => process.env.ASH_HOME);
		if (!profile) throw new Error('Expected the isolated Ash profile');
		const page = await workbench.openAgentsWindow(target.kind);
		await new Workbench(page).quickaccess.runCommand('sessions.manage.hooks');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await expect(page.getByRole('tablist', { name: '配置范围' }).getByRole('tab', { name: '全局', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(settings.getByText('已启用 0 个', { exact: true })).toBeVisible();
		await expect(settings.locator('.ash-settings-catalog-group').first()).toHaveAttribute('data-settings-tree-group-id', 'sessions.hooks.sessionstart.group');
		await expect(settings.locator('.ash-settings-catalog-entry')).toHaveCount(3);
		await expect(settings.locator('.ash-settings-catalog-entry').last()).toBeInViewport();
		await settings.getByText('已启用 0 个', { exact: true }).click();
		await test.info().attach('hooks-catalog', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
		const sessionStart = settings.locator('[data-settings-tree-group-id="sessions.hooks.sessionstart.group"]');
		await expect(sessionStart.locator('button[aria-expanded][aria-controls]')).toHaveAttribute('aria-expanded', 'true');
		await expect(sessionStart.getByRole('switch', { name: '启用钩子 会话开始时记录 Git 状态' })).not.toBeChecked();
		const stop = settings.locator('[data-settings-tree-group-id="sessions.hooks.stop.group"]');
		await expect(stop.locator('button[aria-expanded][aria-controls]')).toHaveAttribute('aria-expanded', 'true');
		const staged = stop.getByRole('switch', { name: '启用钩子 检查 Git 已暂存补丁' });
		const unstaged = stop.getByRole('switch', { name: '启用钩子 检查 Git 未暂存补丁' });
		await expect(staged).not.toBeChecked();
		await expect(unstaged).not.toBeChecked();
		await expect(stop.getByText('Ash 内置', { exact: true })).toHaveCount(2);
		await staged.press('Space');
		await expect(staged).toBeChecked();
		await expect(unstaged).not.toBeChecked();
		const configPath = join(profile, 'hooks.toml');
		await expect.poll(() => readFile(configPath, 'utf8')).toMatch(/^enabledBuiltins = \[\s*"gitIndexCheckOnStop",?\s*\]\s*$/u);
		await stop.getByRole('button', { name: '暂停整组 Stop 钩子' }).click();
		await expect(stop.getByText('整组已暂停，恢复后按各项开关执行。')).toBeVisible();
		const pausedConfig = await readFile(configPath, 'utf8');
		const view = stop.getByRole('button', { name: '查看“检查 Git 已暂存补丁”的内置配置', exact: true });
		await expect(stop.getByRole('button', { name: '编辑配置', exact: true })).toHaveCount(0);
		await view.click();
		const preview = page.getByRole('dialog', { name: 'Stop 内置钩子', exact: true });
		const previewContents = preview.locator('.view-lines');
		await expect(previewContents).toContainText('此事件的钩子组已暂停。');
		await expect(previewContents).toContainText('检查 Git 未暂存补丁');
		await expect(previewContents).toContainText('检查 Git 已暂存补丁');
		await expect(previewContents).toContainText('program = "git"');
		await expect(previewContents).toContainText('"--cached"');
		await expect(previewContents).toContainText('enablement = "enabled"');
		await expect(previewContents).toContainText('enablement = "disabled"');
		await expect(previewContents).not.toContainText('user:hook:stop-');
		await page.keyboard.insertText('# Should not be editable');
		await expect(previewContents).not.toContainText('Should not be editable');
		await page.keyboard.press('Escape');
		await expect(preview).toBeHidden();
		expect(await readFile(configPath, 'utf8')).toBe(pausedConfig);

		await stop.getByRole('button', { name: '恢复整组 Stop 钩子' }).click();
		await expect(staged).toBeChecked();
		await expect(unstaged).not.toBeChecked();
		await staged.press('Space');
		await expect(staged).not.toBeChecked();
		await expect.poll(() => readFile(configPath, 'utf8')).not.toContain('enabledBuiltins');
		const original = await readFile(configPath, 'utf8');

		await view.click();
		await expect(previewContents).not.toContainText('enablement = "enabled"');
		await preview.getByRole('button', { name: '编辑全局 hooks.toml', exact: true }).click();
		const modal = page.getByRole('dialog', { name: 'hooks.toml', exact: true });
		await expect(modal).toBeVisible();
		const contents = modal.locator('.view-lines');
		await expect(contents).not.toContainText('user:hook:stop-');
		await page.keyboard.press('Escape');
		await expect(modal).toBeHidden();
		expect(await readFile(configPath, 'utf8')).toBe(original);

		await settings.getByRole('button', { name: '全部触发事件 · 33' }).click();
		const empty = settings.locator('[data-settings-tree-group-id="sessions.hooks.pretooluse.group"]');
		await empty.getByRole('button', { name: '为 PreToolUse 添加钩子', exact: true }).click();
		const draft = page.getByRole('dialog', { name: '添加钩子', exact: true });
		await expect(draft.getByRole('combobox')).toContainText('PreToolUse');
		await test.info().attach('hooks-form', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
		await draft.getByRole('textbox', { name: '钩子 ID' }).fill('format');
		await draft.getByRole('textbox', { name: '程序' }).fill('fixture-format');
		const args = draft.getByRole('textbox', { name: '参数（JSON 数组）' });
		await args.fill('invalid');
		await draft.getByRole('button', { name: '在编辑器中检查' }).click();
		await expect(draft.getByRole('status')).toContainText('非空字符串');
		await args.fill('["two words"]');
		await draft.getByRole('button', { name: '在编辑器中检查' }).click();
		await expect(modal).toBeVisible();
		await expect(contents).toContainText('user:hook:format');
		await expect(contents).toContainText('enablement = "disabled"');
		expect(await readFile(configPath, 'utf8')).toBe(original);
		await page.keyboard.press('ControlOrMeta+s');
		await expect.poll(() => readFile(configPath, 'utf8')).toContain('args = ["two words"]');
		await page.keyboard.press('Escape');
		await expect(empty.getByRole('switch', { name: '启用钩子 user:hook:format' })).toBeVisible();
		await expect(empty.getByRole('switch')).not.toBeChecked();
	});

	test('Recommended Hooks install once, remain disabled and can be found in collapsed sections', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		if (!('evaluate' in application)) throw new Error('Expected Electron');
		const profile = await application.evaluate(() => process.env.ASH_HOME);
		if (!profile) throw new Error('Expected the isolated Ash profile');
		const file = join(profile, 'hooks.toml');
		const original = '# keep this note\r\nenabledBuiltins = ["gitIndexCheckOnStop"]\r\n';
		await writeFile(file, original);
		const page = await workbench.openAgentsWindow(target.kind);
		const quickAccess = new Workbench(page).quickaccess;
		await quickAccess.runCommand('sessions.manage.hooks');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const allEvents = settings.getByRole('button', { name: '全部触发事件 · 33' });
		const list = settings.locator('[data-settings-tree-group-id="sessions.hookCatalog.available"]');
		const templates = settings.locator('.ash-settings-catalog-template');
		const more = settings.getByRole('button', { name: '查看全部 8 项' });
		const search = settings.getByRole('searchbox', { name: /^搜索事件/u });
		await expect(settings.getByText('已启用 1 个')).toBeVisible();
		await expect(templates).toHaveCount(3);
		await expect(allEvents).toHaveAttribute('aria-expanded', 'false');
		await expect(list.getByText('PreToolUse', { exact: true })).toBeHidden();
		await more.press('Enter');
		await expect(templates).toHaveCount(8);
		await expect(settings.getByRole('button', { name: '收起', exact: true })).toBeFocused();
		await allEvents.scrollIntoViewIfNeeded();
		await testInfo.attach('hooks-expanded', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
		await settings.getByRole('button', { name: '收起', exact: true }).press('Space');
		await expect(templates).toHaveCount(3);
		await search.fill('计划步骤完成时发送通知');
		await expect(templates).toHaveCount(1);
		await expect(templates.first()).toContainText('桌面通知');
		await search.clear();
		const settingsSearch = sessionsSettingsNavigation(settings).getByRole('searchbox');
		await settingsSearch.fill('@id:sessions.hookCatalog.template.ash-notify-task');
		await expect(templates).toHaveCount(1);
		await expect(templates.first()).toContainText('桌面通知');
		await settingsSearch.clear();
		await expect(templates).toHaveCount(3);
		await allEvents.press('Space');
		await expect(list.locator('.ash-settings-catalog-group')).toHaveCount(33);
		await expect(list.getByRole('button', { name: '为 Stop 添加钩子' })).toBeVisible();
		await allEvents.press('Space');
		await expect(allEvents).toHaveAttribute('aria-expanded', 'false');
		expect(await readFile(file, 'utf8')).toBe(original);
		const title = '应用补丁后格式化代码';
		const add = settings.getByRole('button', { name: `添加“${title}”，默认关闭` });
		await add.click();
		const toggle = settings.getByRole('switch', { name: `启用钩子 ${title}` });
		await expect(toggle).toBeVisible();
		await expect(toggle).not.toBeChecked();
		await expect(toggle).toBeFocused();
		await expect(add).toHaveCount(0);
		const saved = await readFile(file, 'utf8');
		expect(saved.startsWith(original)).toBe(true);
		expect(saved).toContain('event = "postToolUse"\r\nenablement = "disabled"\r\nmatcher.toolNames = ["apply_patch"]');
		await testInfo.attach('template-installed', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);
		await quickAccess.runCommand('sessions.manage.hooks');
		await expect(toggle).toBeVisible();
		await expect(toggle).not.toBeChecked();
		await expect(settings.getByRole('button', { name: '查看全部 7 项' })).toBeVisible();
		await expect(settings.getByText('已启用 1 个')).toBeVisible();
		expect(await readFile(file, 'utf8')).toBe(saved);
		// The settings page reloads these declarations through the real App Server TOML parser.
		const entries = settings.locator('.ash-settings-catalog-entry');
		for (let count = 5; count <= 11; count++) {
			await templates.first().getByRole('button').click();
			await expect(entries).toHaveCount(count);
		}
		await expect(templates).toHaveCount(0);
		await expect(entries.getByRole('switch', { checked: true })).toHaveCount(1);
		await expect(entries.getByRole('switch', { checked: false })).toHaveCount(10);
		expect((await readFile(file, 'utf8')).match(/enablement = "disabled"/gu)).toHaveLength(8);
	});

	test('Hook switches persist global and project event and individual enablement', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
		if (!('evaluate' in application)) throw new Error('Expected Electron');
		const profile = await application.evaluate(() => process.env.ASH_HOME);
		if (!profile) throw new Error('Expected the isolated Ash profile');
		const root = testWorkspace.directory;
		const projectName = 'Hooks fixture';
		const sessionName = 'Project Hook settings';
		const userHook = 'user:hook:global-switch';
		const connection = await connectProfile(application, undefined, root, workbench.page, { directoryGrantsHost: true });
		try {
			const { client } = connection;
			const { revision } = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['config/directoryGrants/set'], {
				path: root, expectedRevision: revision, commandId: randomUUID(), permissions: [...DEVELOPMENT_DIR_PERMISSIONS],
			});
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId: randomUUID(), name: projectName, description: '', scope: 'code',
				materials: [{ kind: 'folder', name: projectName, path: pathToFileURL(root).toString() }],
			});
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'workspace', title: sessionName, agent: { type: 'default' },
				executionTarget: { type: 'local', root },
			});
			await client.request(APP_SERVER_METHODS['session/dirs/add'], {
				sessionId: session.sessionId, path: root, permissions: [...DEVELOPMENT_DIR_PERMISSIONS],
			});
			const { sources } = await client.request(APP_SERVER_METHODS['hook/list'], { sessionId: session.sessionId });
			const projectSource = sources.find(source => source.enablementTarget?.type === 'project');
			if (!projectSource) throw new Error('Expected the fixture’s writable Hook source');
			const projectHook = `${projectSource.namespace}:hook:project-switch`;
			const declaration = (id: string) => `["${id}"]\nid = "${id}"\nevent = "preToolUse"\nenablement = "disabled" # keep project comment\n["${id}".action]\ntype = "process"\nprogram = "fixture-hook"\n`;
			const globalFile = join(profile, 'hooks.toml');
			const projectFile = projectSource.configPath;
			const projectText = declaration(projectHook) + '\n' + declaration(`${projectSource.namespace}:hook:unrelated`);
			await mkdir(join(root, '.ash'), { recursive: true });
			await writeFile(globalFile, declaration(userHook));
			await writeFile(projectFile, projectText);

			const page = await workbench.openAgentsWindow(target.kind, 'code');
			await page.locator(`.ash-sessions-list [data-item="session:${session.sessionId}"] .ash-sessions-list-item`).click();
			await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat:visible')).toHaveAttribute('data-session-id', session.sessionId);
			await new Workbench(page).quickaccess.runCommand('sessions.manage.hooks');
			const settings = page.getByRole('region', { name: '设置', exact: true });
			const event = settings.locator('[data-settings-tree-group-id="sessions.hooks.pretooluse.group"]');
			const summary = event.locator('button[aria-expanded][aria-controls]');
			await expect(summary.getByRole('switch')).toHaveCount(0);
			const group = event.getByRole('button', { name: /^(暂停|恢复)整组 PreToolUse 钩子$/u });
			const notification = settings.locator('[data-settings-tree-group-id="sessions.hooks.notification.group"]');
			await expect(notification.getByRole('switch')).toHaveCount(0);
			await expect(summary).toHaveAttribute('aria-expanded', 'true');
			await summary.click();
			await expect(summary).toHaveAttribute('aria-expanded', 'false');
			await expect(group).toHaveText('暂停整组');
			await group.press('Space');
			await expect(group).toHaveText('恢复整组');
			await expect(group).toBeFocused();
			await expect(summary).toHaveAttribute('aria-expanded', 'false');
			await expect.poll(() => readFile(globalFile, 'utf8')).toMatch(/pausedEvents = \[.*"preToolUse"/su);
			await summary.click();
			const global = event.getByRole('switch', { name: `启用钩子 ${userHook}`, exact: true });
			await expect(global).not.toBeChecked();
			await global.press('Space');
			await expect(global).toBeChecked();
			await expect.poll(() => readFile(globalFile, 'utf8')).toMatch(/enablement = "enabled"/u);
			await expect(global).toBeFocused();
			await expect(global).toHaveAccessibleDescription('此事件的钩子组已暂停。');
			await testInfo.attach('global-hook-switch', { body: await page.screenshot(), contentType: 'image/png' });

			await page.getByRole('tablist', { name: '配置范围' }).getByRole('tab', { name: projectName }).click();
			const project = event.getByRole('switch', { name: `启用钩子 ${projectHook}`, exact: true });
			await expect(project).toBeEnabled();
			await expect(project).not.toBeChecked();
			await project.press('Space');
			await expect(project).toBeChecked();
			const mixedProjectText = projectText.replace('enablement = "disabled"', 'enablement = "enabled"');
			await expect.poll(() => readFile(projectFile, 'utf8')).toBe(mixedProjectText);
			const sibling = event.getByRole('switch', { name: /:hook:unrelated$/u });
			await expect(sibling).not.toBeChecked();
			await expect(group).toHaveText('暂停整组');
			await group.click();
			await expect(group).toHaveText('恢复整组');
			await expect(project).toBeChecked();
			await expect(sibling).not.toBeChecked();
			await expect(summary).toHaveAttribute('aria-expanded', 'true');
			await expect(event.getByText('整组已暂停，恢复后按各项开关执行。', { exact: true })).toBeVisible();
			await expect.poll(() => readFile(projectFile, 'utf8')).toBe('pausedEvents = ["preToolUse"]\n' + mixedProjectText);
			await testInfo.attach('project-hook-switch', { body: await page.screenshot(), contentType: 'image/png' });
			await group.click();
			await expect(group).toHaveText('暂停整组');
			await expect(project).toBeChecked();
			await expect(sibling).not.toBeChecked();
			await expect.poll(() => readFile(projectFile, 'utf8')).toBe(mixedProjectText);
			await project.press('Space');
			await expect(project).not.toBeChecked();
			await expect.poll(() => readFile(projectFile, 'utf8')).toBe(projectText);
			const modal = page.getByRole('dialog', { name: 'hooks.toml', exact: true });
			const hookId = `sessions.hooks.hook.${encodeURIComponent(projectHook)}`;
			const hookSearch = settings.getByRole('searchbox', { name: /^搜索事件/u });
			await hookSearch.fill(projectHook);
			await expect(project).toBeVisible();
			await expect(sibling).toHaveCount(0);
			await hookSearch.clear();
			await expect(sibling).toBeVisible();
			const settingsSearch = sessionsSettingsNavigation(settings).getByRole('searchbox');
			await settingsSearch.fill(`@id:${hookId}`);
			const hook = settings.locator(`[data-settings-tree-item-id="${hookId}"]`);
			await expect(hook).toBeVisible();
			await expect(event.locator('[data-settings-tree-item-id^="sessions.hooks.hook."]')).toHaveCount(1);
			await expect(sibling).toHaveCount(0);
			await hook.getByRole('button', { name: `编辑钩子 ${projectHook}`, exact: true }).click();
			await expect(modal.locator('.view-lines')).toContainText('project-switch');
			await expect(modal.locator('.view-lines')).not.toContainText(':hook:preToolUse-');
			await modal.locator('.ash-modal-editor-close button').click();
			await expect(settingsSearch).toHaveValue(`@id:${hookId}`);
			await expect(hook.getByRole('button', { name: `编辑钩子 ${projectHook}`, exact: true })).toBeFocused();
			expect(await readFile(projectFile, 'utf8')).toBe(projectText);
			await settingsSearch.clear();
			await expect(settings.getByRole('button', { name: '查看全部 7 项' })).toBeVisible();
			await settings.getByRole('button', { name: '添加“记录工具调用失败”，默认关闭' }).click();
			const logging = settings.getByRole('switch', { name: '启用钩子 记录工具调用失败' });
			await expect(logging).toBeVisible();
			await expect(logging).not.toBeChecked();
			const savedProject = await readFile(projectFile, 'utf8');
			expect(savedProject.startsWith(projectText)).toBe(true);
			expect(savedProject).toContain(`id = "${projectSource.namespace}:hook:ash-log-failures"`);
			expect(await readFile(globalFile, 'utf8')).not.toContain('ash-log-failures');
			await page.getByRole('tablist', { name: '配置范围' }).getByRole('tab', { name: '全局' }).click();
			await expect(logging).toHaveCount(0);
			await expect(group).toHaveText('恢复整组');
			await group.press('Space');
			await expect(group).toHaveText('暂停整组');
			await expect(global).toBeChecked();
			await expect.poll(() => readFile(globalFile, 'utf8')).not.toContain('pausedEvents');
		} finally {
			await connection.close();
		}
	});

	test('Settings opens without searching and the Hooks command selects its category', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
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
		const configuration = page.getByRole('region', { name: '设置', exact: true });
		await expect(configuration.getByRole('heading', { name: '个人资料', exact: true, level: 1 })).toBeFocused();
		await expect(sessionsSettingsNavigation(configuration).getByRole('searchbox')).not.toBeFocused();
		await expect(sessionsSettingsNavigation(configuration).getByRole('button', { name: '钩子', exact: true })).toBeVisible();
		await new Workbench(page).quickaccess.runCommand('sessions.manage.hooks');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await expect(sessionsSettingsNavigation(settings).getByRole('button', { name: '钩子', exact: true }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'hook');
		await expect(settings.locator('[data-settings-tree-group-id^="sessions.hooks."]:not([data-settings-tree-group-id="sessions.hooks.group"])')).toHaveCount(33);
		const toolbar = page.locator('.ash-modal-editor-title-controls > .ash-sessions-settings-toolbar');
		const tabs = toolbar.getByRole('tablist', { name: '配置范围' });
		const refresh = toolbar.getByRole('button', { name: '刷新', exact: true });
		const global = tabs.getByRole('tab', { name: '全局', exact: true });
		await expect(settings.getByRole('tablist', { name: '配置范围' })).toHaveCount(0);
		await expect(settings.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0);
		const [toolbarBounds, tabBounds, refreshBounds] = await Promise.all([toolbar.boundingBox(), global.boundingBox(), refresh.boundingBox()]);
		expect(tabBounds!.x - toolbarBounds!.x).toBeCloseTo(16, 0);
		expect(toolbarBounds!.x + toolbarBounds!.width - refreshBounds!.x - refreshBounds!.width).toBeCloseTo(8, 0);
		expect(tabBounds!.y + tabBounds!.height / 2).toBeCloseTo(refreshBounds!.y + refreshBounds!.height / 2, 0);
		await expect(global).toHaveAttribute('aria-selected', 'true');
		await expect(global).toHaveAccessibleDescription('当前用户配置，跨项目生效');
		await global.hover();
		await expect(page.getByRole('tooltip').getByText('当前用户配置，跨项目生效', { exact: true })).toBeVisible();
		if (target.appServerMode === 'required') {
			await expect(settings.getByText('已配置的钩子', { exact: true })).toBeVisible();
			for (const name of ['Ash Project', 'Pagination Project']) {
				const project = tabs.getByRole('tab', { name, exact: true });
				await expect(project).toBeVisible();
				await expect(project).toHaveAccessibleDescription('仅在此项目中生效');
			}
			await tabs.getByRole('tab', { name: 'Ash Project', exact: true }).hover();
			await expect(page.getByRole('tooltip').getByText('仅在此项目中生效', { exact: true })).toBeVisible();
			await expect(global).toHaveAttribute('aria-selected', 'true');
			await testInfo.attach('hook-project-scope-tooltip', { body: await page.screenshot(), contentType: 'image/png' });
		}
		const beforeTool = settings.locator('[data-settings-tree-group-id="sessions.hooks.pretooluse.group"]');
		const events = settings.getByRole('button', { name: '全部触发事件 · 33' });
		await expect(events).toHaveAttribute('aria-expanded', 'false');
		await events.click();
		const title = beforeTool.getByRole('heading', { name: '工具执行前', exact: true });
		const identifier = beforeTool.getByText('PreToolUse', { exact: true });
		await expect(title).toBeVisible();
		await expect(beforeTool.locator('.ash-count-badge:visible')).toHaveCount(0);
		const titleBounds = (await title.boundingBox())!;
		const idBounds = (await identifier.boundingBox())!;
		expect(idBounds.x).toBeGreaterThan(titleBounds.x + titleBounds.width);
		expect(Math.abs(idBounds.y + idBounds.height / 2 - titleBounds.y - titleBounds.height / 2)).toBeLessThan(2);
		await testInfo.attach('hooks-in-sessions-settings', { body: await page.screenshot(), contentType: 'image/png' });
		const search = settings.getByRole('searchbox', { name: /^搜索事件/u });
		await search.fill('PreToolUse');
		await expect(settings.locator('.ash-settings-catalog-group')).toHaveCount(1);
		await search.press('Tab');
		const add = settings.getByRole('button', { name: '添加钩子', exact: true });
		if (await add.isEnabled()) {
			await expect(add).toBeFocused();
			await expect(add).toHaveCSS('outline-style', 'solid');
		}
		await search.clear();
		const settingsSearch = sessionsSettingsNavigation(settings).getByRole('searchbox');
		await settingsSearch.fill('@id:sessions.hooks.pretooluse');
		await expect(tabs).toHaveCount(0);
		await expect(settings.locator('[data-settings-tree-group-id^="sessions.hooks."]:not([data-settings-tree-group-id="sessions.hooks.group"])')).toHaveCount(1);
		await expect(beforeTool).toBeVisible();
		await expect(title).toBeVisible();
		await settingsSearch.clear();
		await expect(global).toHaveAttribute('aria-selected', 'true');
		await sessionsSettingsNavigation(settings).locator('[data-settings-category-id="browser"]').click();
		await expect(refresh).toHaveCount(0);
		await expect(settings.getByRole('heading', { name: '下载', exact: true })).toBeVisible();
		await expect(settings.getByRole('heading', { name: '可信域名', exact: true })).toHaveCount(0);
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

test('Sessions Memory guards unsaved changes when leaving Settings', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const quickAccess = new QuickAccess(page);
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	const memory = settings.locator('.ash-memories');
	const title = memory.getByRole('textbox', { name: 'Memory title', exact: true });
	const body = memory.getByRole('textbox', { name: 'Memory content', exact: true });
	const save = memory.getByRole('button', { name: 'Save memory', exact: true });
	const close = sessionsSettingsCloseButton(settings);
	const manage = memory.getByRole('button', { name: 'Manage saved memories', exact: true });
	const prompt = page.getByText('Discard unsaved memory changes?', { exact: true });
	const clickBackdrop = () => page.mouse.click(5, 5);
	await quickAccess.runCommand('ash.memories.open');
	await manage.click();
	await memory.getByRole('button', { name: 'New memory', exact: true }).click();
	await expect(save).toBeEnabled();
	await title.fill('Synthetic saved memory');
	await body.fill('Saved content');
	await save.click();
	await expect(memory.getByText('Memory saved.', { exact: true })).toBeVisible();

	await body.fill('Unsaved edit');
	for (const dismiss of [() => body.press('Escape'), () => close.click(), clickBackdrop]) {
		await dismiss();
		await expect(prompt).toBeVisible();
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(prompt).toBeHidden();
		await expect(settings).toBeVisible();
		await expect(body).toHaveValue('Unsaved edit');
	}
	await clickBackdrop();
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
		const page = await workbench.openAgentsWindow(target.kind, 'code');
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

test('Desktop app shows the running version first and makes it selectable and searchable', { tag: ['@electron-ui'] }, async ({ application, target, workbench }, testInfo) => {
	if (!('browserWindow' in application)) throw new Error('Expected Electron');
	const version = await application.evaluate(({ app }) => app.getVersion());
	const page = await workbench.openAgentsWindow(target.kind);
	await page.keyboard.press('ControlOrMeta+,');
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	const navigation = sessionsSettingsNavigation(settings);
	const desktop = navigation.getByRole('button', { name: 'Desktop app', exact: true });
	await desktop.click();
	const row = settings.getByRole('group', { name: 'Desktop app version', exact: true });
	const value = row.getByText(version, { exact: true });
	const items = settings.locator('[data-settings-item-id]');
	await expect(items.first()).toHaveAccessibleName('Desktop app version');
	await expect(value).toBeVisible();
	await settings.screenshot({ path: testInfo.outputPath('desktop-app-version.png'), scale: 'css' });
	await value.click();
	expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(version);
	const search = navigation.getByRole('searchbox');
	await search.fill('@id:general.version');
	await expect(items).toHaveCount(1);
	await expect(value).toBeVisible();
	await search.fill('@modified');
	await expect(row).toHaveCount(0);
	await search.fill(version);
	await expect(value).toBeVisible();
	await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
	await desktop.click();
	await expect(value).toBeVisible();
});

test('Sessions Desktop app settings switch the interface language in place and persist it', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench, reloadWorkbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await page.getByRole('button', { name: 'Accounts', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true }).click();
	const runOnStartup = settings.getByRole('switch', { name: 'Run on startup', exact: true });
	const supportsLoginItems = process.platform === 'win32' || process.platform === 'darwin';
	if (supportsLoginItems) {
		await expect(settings.getByRole('group', { name: 'Run on startup', exact: true }).locator('.ash-configuration-setting-description:visible')).toHaveCount(0);
		await expect(runOnStartup).not.toBeChecked();
		await runOnStartup.press('Space');
		await expect(runOnStartup).toBeChecked();
	} else {
		await expect(runOnStartup).toHaveCount(0);
	}
	const startup = settings.getByRole('toolbar', { name: 'Startup window', exact: true });
	await expect(startup.getByRole('button')).toHaveCount(2);
	await expect(startup.locator('[data-ash-icon-id="ide-window"]')).toBeVisible();
	await expect(startup.locator('[data-ash-icon-id="agent-window"]')).toBeVisible();
	await expect(startup.getByRole('button', { name: 'IDE', exact: true })).toBeVisible();
	await expect(startup.getByRole('button', { name: 'Agent window', exact: true })).toBeVisible();
	await expect(settings.getByRole('group', { name: 'Startup window', exact: true }).locator('.ash-configuration-setting-description:visible')).toHaveCount(0);
	await expect(sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop App', exact: true })).toHaveCount(0);
	const language = settings.getByRole('combobox', { name: 'Interface language', exact: true });
	await expect(language).toHaveText('English');
	await language.press('Enter');
	await page.getByRole('option', { name: '简体中文', exact: true }).click();
	const liveSettings = page.getByRole('region', { name: '设置', exact: true });
	await expect(liveSettings.getByRole('combobox', { name: '界面语言', exact: true })).toBeFocused();
	await expect(liveSettings.getByRole('toolbar', { name: '启动窗口', exact: true })).toBeVisible();
	await expect(liveSettings.getByRole('switch', { name: '使用提示', exact: true })).toBeVisible();
	await sessionsSettingsCloseButton(liveSettings).click();
	await expect(page.locator('[data-action-id="sessions.newSession"] button')).toHaveAccessibleName(/新建(聊天|会话)/u);
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await expect(page.getByRole('menuitem', { name: '设置', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');

	({ workbench } = await reloadWorkbench('quit'));
	page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	const settingsItem = page.getByRole('menuitem', { name: '设置', exact: true });
	await settingsItem.click();
	const chineseSettings = page.getByRole('region', { name: '设置', exact: true });
	await expect(chineseSettings.getByRole('heading', { name: '个人资料', exact: true, level: 1 })).toBeFocused();
	await sessionsSettingsNavigation(chineseSettings).getByRole('button', { name: '桌面应用', exact: true }).click();
	await expect(chineseSettings.getByRole('combobox', { name: '界面语言', exact: true })).toHaveText('简体中文');
	if (supportsLoginItems) {
		const login = chineseSettings.getByRole('switch', { name: '开机自启', exact: true });
		await expect(login).toBeChecked();
		await login.press('Space');
		await expect(login).not.toBeChecked();
	}
	await expect(chineseSettings.getByRole('toolbar', { name: '启动窗口', exact: true })).toBeVisible();
	await expect(chineseSettings.getByRole('group', { name: '启动窗口', exact: true }).locator('.ash-configuration-setting-description:visible')).toHaveCount(0);
	await expect(chineseSettings.getByText('选择 Ash 界面使用的语言。')).toBeHidden();
	await page.screenshot({ path: testInfo.outputPath('general-settings.png'), scale: 'css' });
	await chineseSettings.getByRole('button', { name: '管理存储', exact: true }).click();
	const projectFiles = chineseSettings.locator('[data-settings-tree-item-id="sessions.projects.localFilesLocation"]');
	await expect(projectFiles.getByText('项目文件副本', { exact: true })).toBeVisible();
	await expect(projectFiles.getByRole('button', { name: '更改项目文件副本目录', exact: true })).toBeEnabled();
});

test('Sessions Settings command queries reuse search and restore saved values after reopening', async ({ application, target, workbench, runningApplication }, testInfo) => {
	const settingId = 'chat.tips.enabled';
	await workbench.quickaccess.runCommand('workbench.action.openGlobalKeybindingsFile');
	const group = workbench.editors.groupAt(0);
	await group.editor.waitForEditorFocus();
	await group.editor.input.press('ControlOrMeta+A');
	await group.editor.input.evaluate((element, source) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', source);
		element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
	}, JSON.stringify([
		{ key: 'ctrl+alt+y', command: 'workbench.action.openSettings', args: settingId },
		{ key: 'ctrl+alt+u', command: 'workbench.action.openSettings', args: { query: `@id:${settingId}`, target: 3 } },
		{ key: 'ctrl+alt+i', command: 'workbench.action.openSettings', args: { query: '' } },
		{ key: 'ctrl+alt+o', command: 'workbench.action.openSettings', args: { section: 'appearance' } },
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
	await expect(sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true })).toHaveAttribute('aria-current', 'page');
	await sessionsSettingsCloseButton(settings).click();
	await expect(settings).toHaveCount(0);
	await openQuery();
	await expect(tips(settings)).not.toBeChecked();
	await sessionsSettingsCloseButton(sessionsPage.getByRole('region', { name: 'Settings', exact: true })).click();
	sessionsPage = await workbench.reopenAgentsWindow(application, sessionsPage);
	await openQuery();
	settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await expect(tips(settings)).not.toBeChecked();
	await expect.poll(readSaved).toBe(false);
	await sessionsSettingsCloseButton(settings).click();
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
	}, '{ "window.menuStyle": "custom", "chat.tips.enabled": false, "workbench.activityBar.compact": true }');
	await group.editor.input.press('ControlOrMeta+S');
	await expect(group.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	let sessionsPage = await workbench.openAgentsWindow(target.kind);
	const openSettings = async (): Promise<void> => {
		await sessionsPage.locator('.ash-sessions-activity-bottom button').last().click();
		await sessionsPage.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	};
	await openSettings();
	let settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	const search = sessionsSettingsNavigation(settings).getByRole('searchbox');
	await search.fill('Tips @id:chat.tips.enabled @modified');
	await expect(search).toBeFocused();
	const row = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
	await expect(row.getByRole('switch')).not.toBeChecked();
	await expect(settings.locator('[data-settings-item-id="workbench.activityBar.compact"]')).toHaveCount(0);
	await expect(settings.locator('.ash-models-settings-model-row')).toHaveCount(0);
	let writer: Workbench | undefined;
	const saveExternal = async (tips: boolean | undefined): Promise<void> => {
		const source = JSON.stringify({ 'window.menuStyle': 'custom', 'workbench.activityBar.compact': true, ...(tips === undefined ? {} : { 'chat.tips.enabled': tips }) });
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
	await row.getByRole('switch').press('Shift+F10');
	await settings.getByRole('menuitem', { name: 'Reset Setting', exact: true }).press('Enter');
	await expect(row).toHaveCount(0);
	await expect(settings.getByRole('status').filter({ hasText: 'No settings found.' })).toBeVisible();
	await sessionsSettingsCloseButton(settings).click();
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
	await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@modified @id:chat.tips.enabled');
	await expect(settings.locator('[data-settings-item-id="chat.tips.enabled"]')).toHaveCount(0);
	await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Escape');
	await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('');
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true }).click();
	await expect(settings.locator('[data-settings-item-id="chat.tips.enabled"]').getByRole('switch')).toBeChecked();
	await sessionsSettingsCloseButton(settings).click();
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
	}, '{ "window.menuStyle": "custom", "chat.tips.enabled": true }');
	await group.editor.input.press('ControlOrMeta+S');
	await expect(group.tabs.filter({ hasText: 'User Settings (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
	const sessionsPage = await workbench.openAgentsWindow(target.kind);
	if ('windows' in application) {
		await application.evaluate(({ clipboard }) => {
			const captured = globalThis as typeof globalThis & { sessionsCopyText: string; sessionsCopyCount: number; restoreSessionsCopy(): void; };
			const write = clipboard.writeText.bind(clipboard);
			captured.sessionsCopyText = '';
			captured.sessionsCopyCount = 0;
			clipboard.writeText = async text => { captured.sessionsCopyText = text; captured.sessionsCopyCount++; };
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
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true }).click();
		};
		const row = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
		const toggle = row.getByRole('switch');
		const copy = settings.getByRole('menuitem', { name: 'Copy Setting as JSON', exact: true });
		const openMenu = async (): Promise<void> => {
			await toggle.press('Shift+F10');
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
		await expect(row).toHaveAttribute('aria-keyshortcuts', 'Shift+F10');
		await openMenu();
		await copy.press('Enter');
		await expect(copy).toHaveCount(0);
		await expect(toggle).toBeFocused();
		await expect.poll(read).toEqual({ text: '"chat.tips.enabled": true', count: 1 });
		await openMenu();
		await sessionsPage.keyboard.press('Escape');
		await expect(copy).toHaveCount(0);
		await expect(toggle).toBeFocused();
		await expect(settings).toBeVisible();
		await openMenu();
		// The first Escape dismisses only the menu. The second closes Settings.
		await sessionsPage.keyboard.press('Escape');
		await expect(settings).toBeVisible();
		await sessionsPage.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);
		await expect(sessionsPage.locator('.ash-context-view-menu:not([hidden])')).toHaveCount(0);
		await expect.poll(read).toEqual({ text: '"chat.tips.enabled": true', count: 1 });
		await openSettings();
		await expect(row.getByRole('switch')).toBeChecked();
		await openMenu();
		await copy.press('Enter');
		await expect(toggle).toBeFocused();
		await expect.poll(read).toEqual({ text: '"chat.tips.enabled": true', count: 2 });
		await sessionsSettingsCloseButton(settings).click();
		await expect(settings).toHaveCount(0);
		await expect(sessionsPage.locator('.ash-context-view-menu:not([hidden])')).toHaveCount(0);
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
		'workbench.experimental.modernUI': true,
		'sessions.backgroundColor': 'warm',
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
	await expect(sessionsPage.locator('.ash-sessions-activity-content')).not.toHaveClass(/compact/u);
	await expect(sessionsPage.locator('[data-part="sidebar"]')).not.toHaveClass(/sidebar-right/u);
	await sessionsPage.getByRole('button', { name: 'Accounts', exact: true }).click();
	await sessionsPage.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	const settings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	const navigation = sessionsSettingsNavigation(settings);
	await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
	await settings.locator('[data-configuration-key="sessions.backgroundColor"]').getByRole('combobox').click();
	await expect(sessionsPage.getByRole('option')).toHaveText(['Warm', 'Cool']);
	await sessionsPage.getByRole('option', { name: 'Cool', exact: true }).click();
	await sessionsSettingsCloseButton(settings).press('Enter');
	await expect(settings).toBeHidden();
	sessionsPage = await workbench.reopenAgentsWindow(application, sessionsPage);
	await expect(sessionsPage.locator('.ash-sessions-activity-host.top .ash-sessions-navigation.vertical')).toBeVisible();

	if (target.kind === 'browser') {
		await sessionsPage.getByRole('button', { name: 'Accounts', exact: true }).click();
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
		'workbench.experimental.modernUI': true,
		'sessions.backgroundColor': 'cool',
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
	await expect(page.getByRole('toolbar', { name: 'Chat and Code' }).getByRole('button', { name: 'Ash', exact: true })).toHaveAttribute('aria-pressed', 'true');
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
	// Editing a default also writes a removal rule. Restore it before checking the JSON file.
	await shortcuts.getByRole('button', { name: /^Reset keybinding for /u }).click();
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

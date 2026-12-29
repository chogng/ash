import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectAccountMenuAlignment } from '../../../../test/browser/sessionsLayoutAssertions.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../../../test/automation/sessionsSettings.js';

suite('Sessions keyboard shortcuts', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Agent Window shortcuts track registrations outside the current focus in both views', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const register = (enabled: boolean) => page.evaluate(value => window.ashSessionsIntegration.setTestShortcut(value), enabled);
		const command = 'fixture.unclassifiedShortcut';
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Shortcuts', exact: true }).click();
		const modal = page.getByRole('dialog', { name: 'Agent Window Keyboard Shortcuts' });
		const search = modal.getByRole('searchbox');
		await search.fill(command);
		const row = modal.getByRole('listitem');
		await expect(row).toHaveCount(0);
		await register(true);
		await expect(modal.getByRole('heading', { name: 'Other' })).toBeVisible();
		await expect(row).toHaveText(/Unclassified Shortcut/);
		await expect(row.locator('kbd')).toHaveCount(2);
		await expect(search).toBeFocused();
		await register(false);
		await expect(row).toHaveCount(0);
		await search.press('Escape');
		await search.press('Escape');
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const navigation = sessionsSettingsNavigation(page.locator('.ash-sessions-settings'));
		await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
		await page.getByRole('button', { name: 'Manage keyboard shortcuts' }).click();
		await navigation.getByRole('searchbox').fill(command);
		const setting = page.locator('.ash-settings-shortcut-row').filter({ hasText: 'Unclassified Shortcut' });
		await expect(setting).toHaveCount(0);
		await register(true);
		await expect(setting).toHaveCount(1);
		await register(false);
		await expect(setting).toHaveCount(0);
	});

	for (const locale of ['en', 'zh-CN']) test(`Agent Window shortcuts open from Accounts (${locale})`, async function () {
		const { page, info } = browserTests;
		const chinese = locale === 'zh-CN';
		await openSessionsPage(page, `catalog&locale=${locale}`);
		const titlebar = page.locator('.ash-sessions-titlebar');
		const searchTrigger = titlebar.getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
		const sidebar = page.locator('[data-part="sidebar"]');
		const toggleSidebar = titlebar.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		await toggleSidebar.click();
		await expect(sidebar).toBeHidden();
		await searchTrigger.press('Enter');
		const sidebarSearch = page.locator('.ash-sessions-search-dialog');
		const searchPresentation = (field: Locator) => field.evaluate(element => {
			const style = getComputedStyle(element);
			const dialog = element.closest('dialog')!.getBoundingClientRect();
			const rect = element.getBoundingClientRect();
			return {
				top: rect.top - dialog.top, left: rect.left - dialog.left,
				height: rect.height, border: style.border, background: style.backgroundColor, font: style.font,
			};
		});
		const sidebarField = sidebarSearch.getByRole('combobox');
		await expect(sidebarField).toBeFocused();
		const presentation = await searchPresentation(sidebarField);
		await sidebarField.press('Escape');
		await expect(searchTrigger).toBeFocused();
		await toggleSidebar.click();
		await expect(sidebar).toBeVisible();
		const accounts = page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true });
		const label = chinese ? '快捷键' : 'Shortcuts';
		await accounts.press('Enter');
		const footer = page.locator('.ash-sessions-sidebar-footer');
		const menu = page.locator('.ash-sessions-sidebar-account-menu');
		await expectAccountMenuAlignment(menu, accounts);
		const help = menu.getByRole('menuitem', { name: chinese ? '帮助' : 'Help', exact: true });
		const menuItem = page.getByRole('menuitem', { name: label, exact: true });
		await expect(menuItem).toHaveCount(0);
		await page.keyboard.press('End');
		await expect(help).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(menuItem).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(help).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		const width = (await footer.boundingBox())!.width;
		await page.locator('.ash-primary-sidebar-sash').press('ArrowRight');
		await expect.poll(async () => (await footer.boundingBox())!.width).toBeGreaterThan(width);
		await accounts.click();
		await expectAccountMenuAlignment(menu, accounts);
		await help.hover();
		await expect(menuItem.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'record-keys');
		expect((await menuItem.boundingBox())!.y).toBeCloseTo((await help.boundingBox())!.y, 0);
		await page.screenshot({ path: info.outputPath('sessions-sidebar-account-menu.png') });
		await menuItem.press('Enter');
		const modal = page.getByRole('dialog', { name: chinese ? 'Agent 窗口快捷键' : 'Agent Window Keyboard Shortcuts' });
		const shortcuts = modal.getByRole('region');
		const search = modal.getByRole('searchbox', { name: chinese ? '搜索 Agent 窗口快捷键' : 'Search Agent Window shortcuts' });
		await expect(search).toBeFocused();
		expect(await searchPresentation(search)).toEqual(presentation);
		await expect(modal.getByRole('button')).toHaveCount(1);
		await search.press('Tab');
		await expect(modal.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true })).toBeFocused();
		await page.keyboard.press('Tab');
		const tabs = modal.getByRole('tablist', { name: chinese ? '快捷键分类' : 'Shortcut categories' });
		const all = tabs.getByRole('tab', { name: chinese ? '全部' : 'All', exact: true });
		const general = tabs.getByRole('tab', { name: chinese ? '通用' : 'General', exact: true });
		const diff = tabs.getByRole('tab', { name: chinese ? '差异' : 'Diff', exact: true });
		const apps = tabs.getByRole('tab', { name: chinese ? '应用' : 'Apps', exact: true });
		await expect(all).toBeFocused();
		await expect(all).toHaveAttribute('aria-selected', 'true');
		await all.press('ArrowRight');
		await expect(general).toBeFocused();
		await expect(all).toHaveAttribute('aria-selected', 'true');
		await general.press('Enter');
		await expect(modal.getByRole('tabpanel')).toHaveAccessibleName(chinese ? '通用' : 'General');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		const generalList = shortcuts.getByRole('list');
		await expect(generalList).toHaveCount(1);
		await expect(generalList.getByRole('listitem').filter({ hasText: chinese ? '切换终端' : 'Toggle terminal' })).toBeVisible();
		await expect(generalList.getByRole('listitem').filter({ hasText: chinese ? '移动焦点所在的 Code 工具窗格' : 'Move a focused Code tool pane' })).toBeVisible();
		for (const [title, key] of [
			[chinese ? '搜索会话文件' : 'Search Session Files', 'P'],
			[chinese ? '新建文件' : 'New File', 'N'],
			[chinese ? '全局搜索' : 'Global Search', 'K'],
		] as const) {
			const fileShortcut = generalList.getByRole('listitem').filter({ hasText: title });
			await expect(fileShortcut).toHaveCount(1);
			await expect(fileShortcut.getByRole('img', { name: new RegExp(String.raw`\b${key}\b`, 'i') })).toHaveCount(1);
		}
		await general.press('ArrowDown');
		await expect(search).toBeFocused();
		const terminalRow = shortcuts.getByRole('listitem').filter({ hasText: chinese ? /^切换终端/u : /^Toggle terminal/u });
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await expect(terminalRow).toHaveCount(1);
		await apps.click();
		await expect(search).toHaveValue(chinese ? '切换终端' : 'toggle terminal');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(0);
		await diff.click();
		await search.fill(chinese ? '转到下一个更改' : 'go to next change');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		await expect(shortcuts.getByRole('listitem')).toHaveText(chinese ? /转到下一个更改/ : /Go to Next Change/);
		await expect(shortcuts.getByRole('listitem').locator('kbd')).not.toHaveCount(0);
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await all.click();
		await expect(terminalRow).toHaveCount(1);
		await search.press('Escape');
		await all.focus();
		await page.keyboard.press('Tab');
		await expect(shortcuts).toBeFocused();
		const scrollRail = shortcuts.locator('.ash-scrollbar-track-vertical');
		await expect(scrollRail).toBeVisible();
		const headings = shortcuts.getByRole('heading');
		const headingCount = await headings.count();
		const [left, right] = await Promise.all([headings.nth(0).boundingBox(), headings.nth(1).boundingBox()]);
		expect(right!.x).toBeGreaterThan(left!.x);
		expect(right!.y).toBe(left!.y);
		const viewport = page.viewportSize()!;
		await page.setViewportSize({ width: 600, height: viewport.height });
		const [first, second] = await Promise.all([headings.nth(0).boundingBox(), headings.nth(1).boundingBox()]);
		expect(second!.x).toBe(first!.x);
		expect(second!.y).toBeGreaterThan(first!.y);
		await page.setViewportSize(viewport);
		await expect(shortcuts.getByRole('heading', { name: chinese ? '新建 Code 会话' : 'New Code Session' })).toBeVisible();
		const picker = shortcuts.getByRole('listitem').filter({ hasText: chinese ? '聚焦项目选择器' : 'Focus Project Picker' });
		await expect(picker.locator('kbd')).toHaveCount(4);
		for (const [heading, command, keyCount] of chinese ? [
			['Code 终端', '切换终端', 2],
			['设计画布', '切换到钢笔工具', 1],
			['设计图层', '移动选中的图层 10 像素', 8],
			['设计矢量编辑', '联集', 3],
			['设计文本编辑', '结束文本编辑', 3],
			['设计交互预览', '按页滚动交互预览', 2],
		] as const : [
			['Terminal in Code', 'Toggle terminal', 2],
			['Design Canvas', 'Switch to the pen tool', 1],
			['Design Layers', 'Move selected layers by ten pixels', 8],
			['Design Vector Editing', 'Union selection', 3],
			['Design Text Editing', 'Finish editing text', 3],
			['Design Interaction Preview', 'Scroll the interaction preview by a page', 2],
		] as const) {
			const group = shortcuts.getByRole('heading', { name: heading, exact: true }).locator('+ ul');
			await expect(group.getByRole('listitem').filter({ hasText: command }).locator('kbd')).toHaveCount(keyCount);
		}
		const designCanvas = shortcuts.getByRole('heading', { name: chinese ? '设计画布' : 'Design Canvas', exact: true }).locator('+ ul');
		await expect(designCanvas.getByRole('listitem').filter({ hasText: chinese ? '保存设计' : 'Save design' }).locator('kbd')).toHaveCount(2);
		await expect(designCanvas.getByText(chinese ? '保存' : 'Save', { exact: true })).toHaveCount(0);
		await shortcuts.getByRole('heading', { name: chinese ? '设计交互预览' : 'Design Interaction Preview' }).scrollIntoViewIfNeeded();
		await expect(search).toBeInViewport();
		await expect(tabs).toBeInViewport();
		const rightColumn = shortcuts.getByRole('heading', { name: chinese ? '设计图层' : 'Design Layers', exact: true }).locator('+ ul');
		expect((await rightColumn.boundingBox())!.x + (await rightColumn.boundingBox())!.width).toBeLessThanOrEqual((await scrollRail.boundingBox())!.x);
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await expect(shortcuts.getByRole('heading', { name: chinese ? 'Code 终端' : 'Terminal in Code', exact: true })).toBeVisible();
		await expect(terminalRow).toHaveCount(1);
		await search.fill('primary+k');
		await expect(picker).toBeVisible();
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '聚焦环境选择器' : 'Focus Environment Picker' })).toBeVisible();
		await search.fill('primary + k primary + f');
		await expect(shortcuts.getByRole('heading')).toHaveText(chinese ? '新建 Code 会话' : 'New Code Session');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
		await expect(picker).toBeVisible();
		const mac = (await picker.locator('kbd').allTextContents()).includes('⌘');
		if (mac) {
			await search.fill('⌘ K ⌘ F');
			await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
			await expect(picker).toBeVisible();
		}
		await search.fill(chinese ? '设计交互预览' : 'design interaction preview');
		await expect(shortcuts.getByRole('heading')).toHaveText(chinese ? '设计交互预览' : 'Design Interaction Preview');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(3);
		await search.fill('Page Up');
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '按页滚动交互预览' : 'Scroll the interaction preview by a page' })).toBeVisible();
		await search.fill('+');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '放大' : 'Zoom in' })).toBeVisible();
		await search.fill(chinese ? '拆分编辑器' : 'split editor');
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '拆分编辑器' : 'Split Editor' })).toBeVisible();
		const modelPickerTitle = chinese ? '聊天：打开模型选择器' : 'Chat: Open Model Picker';
		const pickerQueries = ['workbench.action.chat.openModelPicker', chinese ? '选择推理强度' : 'Select effort', mac ? '⌥⌘.' : 'Ctrl+Alt+.'];
		for (const query of pickerQueries) {
			await search.fill(query);
			await expect(shortcuts.getByRole('listitem').filter({ hasText: modelPickerTitle }).locator('kbd')).toHaveCount(3);
		}
		await search.fill('workbench.action.chat.openAgentPicker');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		await expect(shortcuts.getByText(chinese ? '没有符合搜索条件的 Agent 窗口快捷键。' : 'No Agent Window shortcuts match your search.')).toBeVisible();
		await search.press('Escape');
		await expect(search).toBeFocused();
		await expect(search).toHaveValue('');
		await expect(shortcuts.getByRole('heading')).toHaveCount(headingCount);
		await page.keyboard.press('Escape');
		await expect(modal).toHaveCount(0);
		await expect(accounts).toBeFocused();
		await accounts.click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		const navigation = sessionsSettingsNavigation(settings);
		const category = navigation.getByRole('navigation').getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true });
		const manage = settings.getByRole('button', { name: chinese ? '管理快捷键' : 'Manage keyboard shortcuts', exact: true });
		const toolbar = page.locator('.ash-sessions-settings-toolbar');
		const parent = toolbar.getByRole('button', { name: chinese ? '返回桌面应用' : 'Back to Desktop app', exact: true });
		const shortcutsTitle = chinese ? '快捷键' : 'Keyboard shortcuts';
		const heading = toolbar.getByRole('heading', { name: shortcutsTitle, level: 1, exact: true });
		await expect(navigation.getByRole('button', { name: label, exact: true })).toHaveCount(0);
		await category.click();
		await expect(manage).toHaveText(chinese ? '管理' : 'Manage');
		await page.screenshot({ path: info.outputPath('sessions-desktop-app.png') });
		await manage.press('Enter');
		await expect(category).toHaveAttribute('aria-current', 'page');
		const edit = settings.getByRole('button', { name: chinese ? /编辑.*全局搜索/ : /Edit shortcut for .*Global Search/ });
		await expect(edit).toBeVisible();
		await expect(heading).toBeFocused();
		await expect(heading).toHaveCSS('clip-path', 'none');
		await expect(settings.locator('.ash-sessions-settings-page')).toHaveAccessibleName(shortcutsTitle);
		await expect(parent).toBeVisible();
		const titleY = (await heading.boundingBox())!.y;
		expect(titleY).toBeLessThan((await settings.boundingBox())!.y);
		const scrollViewport = settings.locator('.ash-sessions-settings-page-scrollable > .ash-scrollbar-viewport');
		const searchBar = settings.locator('.ash-settings-heading-search');
		const initialY = (await searchBar.boundingBox())!.y;
		const divider = () => searchBar.evaluate(node => getComputedStyle(node, '::after').borderBottomStyle);
		const checkDividerWidth = async () => {
			const width = await scrollViewport.evaluate(node => node.clientWidth);
			expect(await searchBar.evaluate(node => parseFloat(getComputedStyle(node, '::after').width))).toBeCloseTo(width, 0);
			expect(await scrollViewport.evaluate(node => node.scrollWidth)).toBe(width);
		};
		expect(await divider()).toBe('none');
		for (const top of [1, 12, 160, 0]) {
			await scrollViewport.evaluate((node, y) => { node.scrollTop = y; }, top);
			await expect.poll(divider).toBe(top ? 'solid' : 'none');
			if (top === 160) await checkDividerWidth();
			expect((await heading.boundingBox())!.y).toBe(titleY);
			expect((await searchBar.boundingBox())!.y).toBe(initialY);
		}
		const shortcutTools = settings.getByRole('toolbar', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
		const more = shortcutTools.getByRole('button', { name: chinese ? /全局搜索.*更多操作/ : /More actions for Global Search/ });
		await expect(shortcutTools.getByRole('button')).toHaveCount(2);
		await expect(edit.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'edit');
		await expect(more.locator('[data-ash-icon-id="ellipsis-large"]')).toBeVisible();
		await expect(edit.locator('.ash-icon-label-container')).toBeHidden();
		const editBox = (await edit.boundingBox())!;
		const moreBox = (await more.boundingBox())!;
		expect(editBox.width).toBe(editBox.height);
		expect(moreBox).toMatchObject({ width: editBox.width, height: editBox.height, y: editBox.y });
		expect(moreBox.x).toBeGreaterThanOrEqual(editBox.x + editBox.width);
		const shortcutRow = edit.locator('xpath=ancestor::*[contains(@class, "ash-settings-shortcut-row")]');
		const rows = settings.locator('.ash-settings-shortcut-row');
		const keycap = shortcutRow.locator('kbd').first();
		await expect(keycap).toHaveCSS('height', '24px');
		const caps = rows.locator('kbd');
		expect(await caps.allTextContents()).toEqual(expect.arrayContaining(['←', '↑', '→', '↓']));
		if (await keycap.textContent() === '⌘') {
			const letterSize = await shortcutRow.locator('kbd').last().evaluate(key => parseFloat(getComputedStyle(key).fontSize));
			for (const symbol of ['⌘', '⇧', '⌥']) {
				await expect(rows.getByText(symbol, { exact: true }).first()).toHaveCSS('font-size', `${letterSize + 1}px`);
			}
		}
		const checkKeycaps = async () => {
			const invalid = await rows.locator('kbd').evaluateAll(keys => keys.filter(key => {
				const style = getComputedStyle(key);
				const { width, height } = key.getBoundingClientRect();
				return style.borderWidth !== '0px' || style.borderRadius !== style.getPropertyValue('--ash-cornerRadius-small').trim() || style.boxShadow !== 'none'
					|| (key.textContent?.length === 1 && width !== height) || key.scrollWidth > key.clientWidth;
			}).map(key => key.textContent));
			expect(invalid).toEqual([]);
		};
		await checkKeycaps();
		await expect(shortcutTools).toHaveCSS('opacity', '0');
		const column = (await keycap.boundingBox())!.x;
		const bounds = (await shortcutRow.boundingBox())!;
		await expect(shortcutRow).toHaveClass(/\bash-configuration-setting\b/);
		expect(bounds.height).toBe(52);
		expect(Math.abs(column - (bounds.x + bounds.width / 2))).toBeLessThan(1);
		expect((await rows.first().locator('kbd').first().boundingBox())!.x).toBe(column);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-settings.png') });
		await keycap.hover();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		expect((await keycap.boundingBox())!.x).toBe(column);
		await category.hover();
		await expect(shortcutTools).toHaveCSS('opacity', '0');
		await edit.focus();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		await edit.press('ArrowRight');
		await expect(more).toBeFocused();
		await more.press('Enter');
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		const expectShortcutMenuIcons = async (modified: boolean) => {
			const entries = [
				[chinese ? '编辑' : 'Edit', 'edit'],
				[chinese ? '添加快捷键' : 'Add Keybinding', 'add-large'],
				[chinese ? '显示相同快捷键' : 'Show Same Keybindings', 'search-large'],
				...(modified ? [[chinese ? '重置' : 'Reset', 'discard']] : []),
				[chinese ? '移除' : 'Remove', 'trash'],
			];
			for (const [name, icon] of entries) {
				const item = page.getByRole('menuitem', { name, exact: true });
				await expect(item.locator(`.ash-menu-leading-slot [data-ash-icon-id="${icon}"]`)).toBeVisible();
			}
		};
		const removeShortcut = page.getByRole('menuitem', { name: chinese ? '移除' : 'Remove', exact: true });
		const checkRemoveHighlight = async () => {
			const { color, background } = await removeShortcut.evaluate(item => {
				const sample = document.createElement('span');
				sample.style.color = 'var(--ash-error-foreground)';
				sample.style.backgroundColor = 'color-mix(in srgb, currentColor 10%, transparent)';
				item.append(sample);
				const { color, backgroundColor } = getComputedStyle(sample);
				sample.remove();
				return { color, background: backgroundColor };
			});
			await expect(removeShortcut).toHaveCSS('color', color);
			await expect(removeShortcut.locator('[data-ash-icon-id="trash"]')).toHaveCSS('color', color);
			await expect(removeShortcut).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await page.keyboard.press('End');
			await expect(removeShortcut).toHaveCSS('background-color', background);
			await page.keyboard.press('Home');
			await expect(page.getByRole('menuitem').first()).not.toHaveCSS('color', color);
			await removeShortcut.hover();
			await expect(removeShortcut).toHaveCSS('background-color', background);
			await expect(removeShortcut).toHaveCSS('color', color);
		};
		await expectShortcutMenuIcons(false);
		await checkRemoveHighlight();
		await page.screenshot({ path: info.outputPath('sessions-shortcut-menu.png') });
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await more.press('ArrowLeft');
		await expect(edit).toBeFocused();
		const searchSettings = navigation.getByRole('searchbox');
		for (const query of pickerQueries) {
			await searchSettings.fill(query);
			await expect(rows.filter({ hasText: modelPickerTitle }).locator('kbd')).toHaveCount(3);
		}
		await searchSettings.fill('@id:sessions.shortcuts.conversations.cancelDictation');
		const fixed = rows.filter({ hasText: chinese ? '取消当前聊天听写' : 'Cancel active chat dictation' });
		await expect(fixed).toHaveCSS('height', `${bounds.height}px`);
		await expect(fixed.locator('kbd')).toHaveCount(1);
		await expect(fixed.getByRole('button')).toHaveCount(0);
		await expect(edit).toHaveCount(0);
		await searchSettings.press('Escape');
		await parent.click();
		await expect(manage).toBeFocused();
		await expect(edit).toHaveCount(0);
		await manage.click();
		await expect(parent).toBeVisible();
		await shortcutRow.hover();
		await edit.click();
		const recording = page.getByRole('dialog', { name: chinese ? /编辑.*全局搜索/ : /Edit shortcut for .*Global Search/ });
		await expect(recording.getByRole('textbox')).toBeFocused();
		await page.keyboard.press('Shift+Alt+ArrowLeft');
		await expect(recording.locator('kbd').last()).toHaveText('←');
		await expect(recording.locator('.ash-keybinding-label')).toHaveAttribute('aria-label', /Left/);
		await page.keyboard.press('Escape');
		await page.keyboard.press('ControlOrMeta+n');
		await expect(recording.getByRole('alert')).toContainText(chinese ? '冲突' : 'conflict');
		await page.screenshot({ path: info.outputPath('sessions-shortcut-recording.png') });
		await expect(recording.getByRole('button', { name: chinese ? '保存' : 'Save', exact: true })).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(recording.getByRole('textbox')).toHaveValue('');
		await page.keyboard.press('Escape');
		await expect(edit).toBeFocused();
		await edit.press('Enter');
		await recording.getByRole('textbox').press('Control+Shift+9');
		await page.keyboard.press('Enter');
		const reset = settings.getByRole('button', { name: chinese ? /重置.*全局搜索/ : /Reset shortcut for .*Global Search/ });
		await expect(reset).toBeVisible();
		await expect(shortcutTools.getByRole('button')).toHaveCount(3);
		await expect(reset.locator('[data-ash-icon-id="discard"]')).toBeVisible();
		await expect(edit).toBeFocused();
		await category.hover();
		await category.focus();
		await expect(reset).toBeVisible();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		await expect(reset).toHaveCSS('opacity', '0.65');
		await expect(edit.locator('..')).toHaveCSS('opacity', '0');
		await expect(more.locator('..')).toHaveCSS('opacity', '0');
		await expect(shortcutRow.locator('.ash-settings-shortcut-modified')).toHaveCount(0);
		expect((await keycap.boundingBox())!.x).toBe(column);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-modified.png') });
		await page.setViewportSize({ width: 660, height: viewport.height });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expect(reset).toBeVisible();
		await shortcutRow.scrollIntoViewIfNeeded();
		await expect.poll(divider).toBe('solid');
		await checkDividerWidth();
		await checkKeycaps();
		const localSearch = settings.getByRole('searchbox', { name: chinese ? '搜索 Agent 窗口快捷键' : 'Search Agent Window shortcuts' });
		const filter = settings.getByRole('button', { name: chinese ? '筛选快捷键' : 'Filter shortcuts' });
		const searchBox = (await localSearch.boundingBox())!;
		expect((await filter.boundingBox())!.x).toBeGreaterThan(searchBox.x + searchBox.width);
		const resetBox = (await reset.boundingBox())!;
		const pencil = (await edit.boundingBox())!;
		expect(Math.abs(resetBox.y + resetBox.height / 2 - pencil.y - pencil.height / 2)).toBeLessThan(1);
		expect((await keycap.boundingBox())!.y).toBeGreaterThan(pencil.y);
		expect(await rows.evaluateAll(elements => elements.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-narrow.png') });
		await more.press('Enter');
		await checkRemoveHighlight();
		await page.screenshot({ path: info.outputPath('sessions-shortcut-menu-dark.png') });
		await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.setViewportSize(viewport);
		await searchSettings.fill(chinese ? '全局搜索' : 'Global Search');
		await expect(reset).toBeVisible();
		await searchSettings.press('Escape');
		await sessionsSettingsCloseButton(settings).click();
		await accounts.press('Control+Shift+9');
		await expect(sidebarSearch).toBeVisible();
		await page.keyboard.press('Escape');
		await accounts.click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		await searchSettings.fill(shortcutsTitle);
		await manage.click();
		await expect(searchSettings).toHaveValue('');
		await shortcutRow.hover();
		await reset.click();
		await expect(reset).toHaveCount(0);
		await expect(edit).toBeFocused();

		await expect(filter.locator('[data-ash-icon-id="list-filter"]')).toBeVisible();
		// Narrowing and clearing the search should preserve controls and keycaps,
		// including rows temporarily filtered out of the list.
		const retained = await settings.evaluateHandle(element => Array.from(element.querySelectorAll('.ash-settings-shortcut-row kbd, .ash-settings-shortcut-row button')));
		await localSearch.fill('no-matching-shortcut-12345');
		await expect(rows).toHaveCount(0);
		await expect(heading).toHaveCSS('clip-path', 'none');
		const inputBox = settings.locator('.ash-settings-heading-search .ash-input-box');
		await expect(inputBox.getByRole('button')).toHaveCount(0);
		expect((await inputBox.boundingBox())!.width - (await localSearch.boundingBox())!.width).toBeLessThan(4);
		await localSearch.fill(chinese ? '全局' : 'Glob');
		await expect(edit).toBeVisible();
		await localSearch.fill(chinese ? '全局搜索' : 'Global Search');
		await expect(edit).toBeVisible();
		await expect(fixed).toHaveCount(0);
		await searchSettings.fill('@id:sessions.shortcuts.conversations.cancelDictation');
		await expect(fixed).toBeVisible();
		await searchSettings.press('Escape');
		await expect(fixed).toHaveCount(0);
		await localSearch.press('Escape');
		await expect(localSearch).toHaveValue('');
		await expect(fixed).toBeVisible();
		await expect(localSearch).toBeFocused();
		expect(await retained.evaluate(nodes => nodes.length > 0 && nodes.every(node => node.isConnected))).toBe(true);
		await retained.dispose();
		await edit.press('Shift+F10');
		await expect(page.getByRole('menuitem').first()).toBeVisible();
		await page.getByRole('menuitem', { name: chinese ? '添加快捷键' : 'Add Keybinding' }).click();
		await page.getByRole('dialog').getByRole('textbox').press('Control+Shift+8');
		await page.keyboard.press('Enter');
		await expect(edit).toHaveCount(2);
		await filter.click();
		const filterMenu = page.locator('.ash-menu-no-icons').filter({ hasText: chinese ? '已修改' : 'Modified' });
		const allFilters = filterMenu.getByRole('menuitemcheckbox').first();
		await expect(allFilters).toHaveAccessibleName(chinese ? '全部' : 'All');
		await expect(allFilters).toBeChecked();
		await expect(filterMenu.locator('.ash-menu-leading-slot')).toHaveCount(0);
		await filterMenu.getByText(chinese ? '已修改' : 'Modified', { exact: true }).click();
		await expect(edit).toHaveCount(1);
		await expect(filter).toHaveAttribute('aria-pressed', 'true');
		const token = inputBox.getByRole('button');
		await expect(token).toHaveText('@modified');
		await expect(token.locator('.ash-icon')).toHaveCount(0);
		expect((await token.boundingBox())!.x + (await token.boundingBox())!.width).toBeLessThanOrEqual((await localSearch.boundingBox())!.x);
		await expect(reset).toBeVisible();
		await shortcutRow.hover();
		await edit.click({ button: 'right' });
		await expectShortcutMenuIcons(true);
		await removeShortcut.click();
		await expect(edit).toHaveCount(0);
		await localSearch.press('Escape');
		await expect(filter).toHaveAttribute('aria-pressed', 'false');
		await edit.press('Shift+F10');
		await expect(page.getByRole('menuitem').first()).toBeVisible();
		await page.getByRole('menuitem', { name: chinese ? '移除' : 'Remove', exact: true }).click();
		await expect(edit).toHaveAccessibleName(chinese ? /未绑定/ : /Unassigned/);
		await shortcutRow.hover();
		await reset.click();
		await expect(reset).toHaveCount(0);
		await edit.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '显示相同快捷键' : 'Show Same Keybindings' }).click();
		await expect(filter).toHaveAttribute('aria-pressed', 'true');
		await expect(fixed).toHaveCount(0);
		await more.click();
		await page.getByRole('menuitem', { name: chinese ? '显示详情' : 'Show Details', exact: true }).click();
		await expect(shortcutRow).toContainText('isSessionsWindow');
		await page.screenshot({ path: info.outputPath('sessions-shortcut-matches.png') });
		await more.click();
		await page.getByRole('menuitem', { name: chinese ? '隐藏详情' : 'Hide Details', exact: true }).click();
		await expect(shortcutRow).not.toContainText('isSessionsWindow');
		const query = chinese ? '全局搜索' : 'Global Search';
		await localSearch.fill(query);
		await filter.click();
		await expect(allFilters).not.toBeChecked();
		await allFilters.click();
		await expect(filter).toHaveAttribute('aria-pressed', 'false');
		await expect(localSearch).toHaveValue(query);
		await expect(token).toHaveCount(0);
		await localSearch.fill(query + ' @');
		await expect(allFilters).toBeVisible();
		await expect(localSearch).toBeFocused();
		await filterMenu.getByText(chinese ? '已修改' : 'Modified', { exact: true }).click();
		await expect(token).toHaveText('@modified');
		await expect(localSearch).toHaveValue(query);
		await expect(localSearch).toBeFocused();
		await localSearch.fill('@');
		await expect(allFilters).toBeVisible();
		await localSearch.press('Escape');
		await expect(filterMenu).toHaveCount(0);
		await expect(localSearch).toHaveValue('');
		await expect(token).toHaveText('@modified');
		await localSearch.fill('@');
		await localSearch.press('ArrowUp');
		await page.keyboard.press('Enter');
		await expect(token).toHaveText('@unassigned');
		await expect(localSearch).toBeFocused();
		await localSearch.fill('@conflicts ' + query);
		await expect(token).toHaveText('@conflicts');
		await expect(localSearch).toHaveValue(query);
		await filter.click();
		await expect(filterMenu.getByRole('menuitemcheckbox').nth(2)).toBeChecked();
		await filterMenu.getByRole('menuitemcheckbox').last().click();
		await expect(token).toHaveText('@unassigned');
		await page.setViewportSize({ width: 660, height: viewport.height });
		expect((await localSearch.boundingBox())!.width).toBeGreaterThan((await inputBox.boundingBox())!.width * 0.4);
		await expect(inputBox).toHaveJSProperty('scrollWidth', await inputBox.evaluate(box => box.clientWidth));
		await token.click();
		await page.setViewportSize(viewport);
		await expect(localSearch).toBeFocused();
		await expect(localSearch).toHaveValue(query);
		await localSearch.fill('');
		await localSearch.pressSequentially('@modified');
		await expect(token).toHaveText('@modified');
		await localSearch.press('Backspace');
		await expect(token).toHaveCount(0);
		await expect(fixed).toBeVisible();
	});
});

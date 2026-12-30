import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../automation/sessionsSettings.js';
import { customizeSidebar } from '../../automation/sidebar.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Editor } from '../../automation/editor.js';
import { QuickAccess } from '../../automation/quickaccess.js';
import type { StorageTarget } from '../../../src/ash/platform/storage/common/storage.js';

const runtimeErrors = new WeakMap<Page, string[]>();
const sessionPane = '.ash-session-pane > [role="region"]';
const activeSessionPane = `.ash-sessions-chat-slot.active ${sessionPane}`;

async function expectActivityIconSize(navigation: Locator, size: number, horizontal = false): Promise<void> {
	await expect.poll(() => navigation.evaluate(element => element.classList.contains('horizontal'))).toBe(horizontal);
	const labeled = await navigation.evaluate(element => element.classList.contains('labeled'));
	await expect(navigation).not.toHaveClass(/compact/);
	await expect(navigation).toHaveCSS('display', 'flex');
	await expect(navigation).toHaveCSS('justify-content', 'space-between');
	await expect
		.poll(() =>
			navigation.evaluate(
				element =>
					getComputedStyle(element).flexDirection ===
					(element.classList.contains('horizontal') ? 'row' : 'column'),
			),
		)
		.toBe(true);
	const icons = navigation.locator('button .ash-icon-label-icon');
	const itemSize = horizontal ? 24 : 36;
	for (const item of await navigation.locator('.ash-composite-bar-navigation-item > button').all()) {
		if (labeled) {
			expect((await item.boundingBox())!.width).toBeGreaterThan(itemSize);
		} else {
			await expect(item).toHaveCSS('width', `${itemSize}px`);
		}
		await expect(item).toHaveCSS('height', `${itemSize}px`);
	}
	await expect(icons).toHaveCount(horizontal || labeled ? 4 : 5);
	const accounts = navigation.page().getByRole('button', { name: 'Accounts', exact: true });
	await expect(accounts).toHaveCount(1);
	const titlebarAccounts = navigation
		.page()
		.locator('[data-part="titlebar"]')
		.getByRole('button', { name: 'Accounts', exact: true });
	await expect(titlebarAccounts).toHaveCount(horizontal ? 1 : 0);
	if (horizontal) {
		await expect(navigation.getByRole('button', { name: 'Accounts', exact: true })).toHaveCount(0);
		await expect(titlebarAccounts.locator('.ash-icon')).toHaveCSS('width', '16px');
		await expect(titlebarAccounts.locator('.ash-icon')).toHaveCSS('height', '16px');
		await expect(titlebarAccounts).toHaveAttribute('aria-haspopup', 'menu');
	}
	for (const icon of await icons.all()) {
		await expect(icon).toHaveCSS('width', `${size}px`);
		await expect(icon).toHaveCSS('height', `${size}px`);
		const bounds = await icon.evaluate(element => {
			const icon = element.getBoundingClientRect();
			const button = element.closest('button')!.getBoundingClientRect();
			return {
				x: Math.abs(icon.x + icon.width / 2 - button.x - button.width / 2),
				y: Math.abs(icon.y + icon.height / 2 - button.y - button.height / 2),
			};
		});
		if (!labeled) {
			expect(bounds.x).toBeLessThanOrEqual(1);
		}
		expect(bounds.y).toBeLessThanOrEqual(1);
	}
}

test.beforeEach(async ({ page }) => {
	const errors: string[] = [];
	const consoleErrors: string[] = [];
	runtimeErrors.set(page, consoleErrors);
	page.on('console', message => {
		if (message.type() === 'error') consoleErrors.push(message.text());
	});
	page.on('pageerror', error => errors.push(error.message));
	await page.goto('/sessions.html');
	await expect
		.poll(async () => ({ ready: await page.locator('body').getAttribute('data-ready'), errors }))
		.toEqual({ ready: 'true', errors: [] });
});

test.afterEach(async ({ page }) => {
	await expect
		.poll(() =>
			page.evaluate(() => ({
				errors: window.ashSessionsIntegration.errors,
				details: window.ashSessionsIntegration.errorDetails,
			})),
		)
		.toEqual({ errors: [], details: [] });
	expect(runtimeErrors.get(page)).toEqual([]);
});

for (const locale of ['en', 'zh-CN'])
	test(`Sessions Search filters host sessions and restores navigation focus (${locale})`, async ({
		page,
	}, testInfo) => {
		await page.goto(`/sessions.html?multiHost&search&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const search = page.locator('[data-action-id="sessions.search"] button');
		const navigation = page.locator('.ash-sessions-navigation [data-action-id]');
		expect(
			(await navigation.evaluateAll(items => items.map(item => item.getAttribute('data-action-id')))).slice(0, 2),
		).toEqual(['sessions.newSession', 'sessions.search']);
		await expect(search).toHaveAccessibleName(locale === 'en' ? 'Search' : '搜索');
		await search.focus();
		await search.press('Enter');
		const picker = page.locator('.ash-sessions-search-dialog');
		const categories = picker.getByRole('tablist', {
			name: locale === 'en' ? 'Search categories' : '搜索分类',
			exact: true,
		});
		const tasksLabel = locale === 'en' ? 'Tasks' : '任务';
		const input = picker.getByRole('combobox');
		await expect(input).toBeFocused();
		await expect(picker).toHaveAttribute('aria-modal', 'true');
		await expect(picker.locator('.ash-sessions-search-body > h2')).toHaveCount(0);
		await expect(picker.locator('.ash-sessions-search-footer kbd')).toHaveText(['Esc', '↑', '↓', '↵']);
		expect(
			await picker
				.locator('.ash-sessions-search-footer .ash-keybinding-label')
				.evaluateAll(elements => elements.map(element => element.getAttribute('aria-label'))),
		).toEqual(['Escape', 'Up', 'Down', 'Enter']);
		await expect(page.locator('.ash-quick-input-host:not([hidden])')).toHaveCount(0);
		await input.press('Alt+F1');
		const help = page.getByRole('dialog', { name: locale === 'en' ? 'Accessibility Help' : '无障碍帮助', exact: true });
		await expect(help.getByRole('textbox')).toHaveValue(locale === 'en'
			? /Choose Chats to search in Chat or Sessions to search in Code/
			: /「聊天」和「会话」分别搜索 Chat 和 Code 中的记录/);
		await help.press('Escape');
		await expect(help).toHaveCount(0);
		await expect(input).toBeFocused();
		const initialBounds = (await picker.boundingBox())!;
		const viewport = page.viewportSize()!;
		expect(Math.abs(initialBounds.x + initialBounds.width / 2 - viewport.width / 2)).toBeLessThan(2);
		expect(Math.abs(initialBounds.y + initialBounds.height / 2 - viewport.height / 2)).toBeLessThan(2);
		for (let step = 0; step < 10; step++) {
			await page.keyboard.press('Tab');
			expect(await picker.evaluate(element => element.contains(document.activeElement))).toBe(true);
		}
		await input.focus();
		await expect(categories.getByRole('tab')).toHaveText(
			locale === 'en' ? ['All', 'Chats', 'Sessions', 'Projects', tasksLabel, 'Bots'] : ['全部', '聊天', '会话', '项目', tasksLabel, '机器人'],
		);
		await expect(picker.getByRole('option', { name: /Search project fixture/ })).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath(`sessions-search-full-${locale}.png`) });
		await input.fill('Task from Host B');
		await expect(picker.getByRole('option')).toHaveCount(1);
		await expect(picker.getByRole('option')).toContainText('Task from Host B');
		await categories.getByRole('tab', { name: locale === 'en' ? 'Projects' : '项目', exact: true }).click();
		await expect(picker.getByRole('option')).toHaveCount(0);
		await expect(input).toHaveValue('Task from Host B');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Enter');
		await expect(
			categories.getByRole('tab', { name: locale === 'en' ? 'Sessions' : '会话', exact: true }),
		).toHaveAttribute('aria-selected', 'true');
		await expect(picker.getByRole('option')).toHaveCount(1);
		await page.keyboard.press('ArrowDown');
		await expect(input).toBeFocused();
		await input.press('Enter');
		await expect(picker).toHaveCount(0);
		await expect(page.locator(activeSessionPane)).toHaveAccessibleName(
			'Task from Host B',
		);
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.ashSessionsIntegration.multiHost!.calls.some(
						call => call.host === 'Host B' && call.method === 'subscribe',
					),
				),
			)
			.toBe(true);
		await search.click();
		await input.fill('missing_search_result');
		await expect(picker.locator('.ash-sessions-search-empty')).toBeVisible();
		await input.press('Escape');
		await expect(picker).toHaveCount(0);
		await expect(search).toBeFocused();
		await search.click();
		await input.fill('Daily search fixture');
		await categories.getByRole('tab', { name: tasksLabel, exact: true }).click();
		await expect(picker.getByRole('option')).toHaveCount(1);
		await picker.getByRole('option').click();
		const scheduleDialog = page.getByRole('dialog', {
			name: locale === 'en' ? 'Edit scheduled task' : '编辑定时任务',
			exact: true,
		});
		await expect(scheduleDialog).toBeVisible();
		await expect(scheduleDialog.locator('input').first()).toHaveValue('Daily search fixture');
		await scheduleDialog.press('Escape');
		await expect(scheduleDialog).toHaveCount(0);
		await search.click();
		await input.fill('Search project fixture');
		await expect(picker.getByRole('option')).toHaveCount(1);
		await input.press('Enter');
		await expect(page.locator('.ash-projects')).toHaveAccessibleName('Search project fixture');
		if (!(await search.isVisible())) {
			await page
				.getByRole('button', { name: locale === 'en' ? 'Show sidebar' : '显示侧栏', exact: true })
				.click();
		}
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await search.click();
			expect(
				await picker.evaluate(
					element => getComputedStyle(element).color !== getComputedStyle(element).backgroundColor,
				),
			).toBe(true);
			await expect(categories).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			const keycaps = picker.locator('.ash-sessions-search-footer kbd');
			for (const keycap of await keycaps.all()) {
				await expect(keycap).toHaveCSS('height', '20px');
				await expect(keycap).toHaveCSS('border-radius', '4px');
				await expect(keycap).toHaveCSS('box-shadow', 'none');
				await expect(keycap).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				const borders = await keycap.evaluate(element => {
					const styles = getComputedStyle(element);
					return [
						styles.borderTopColor,
						styles.borderRightColor,
						styles.borderBottomColor,
						styles.borderLeftColor,
					];
				});
				expect(new Set(borders).size).toBe(1);
			}
			const buttons = categories.getByRole('tab');
			for (const button of await buttons.all()) {
				await expect(button).toHaveCSS('height', '28px');
				await expect(button).toHaveCSS('border-radius', '8px');
				await expect(button).toHaveCSS('font-size', '14px');
			}
			await expect(picker.getByRole('tabpanel')).toHaveAttribute(
				'aria-labelledby',
				(await buttons.first().getAttribute('id'))!,
			);
			await input.focus();
			await page.keyboard.press('Tab');
			await page.keyboard.press('Tab');
			await expect(buttons.first()).toBeFocused();
			await expect(buttons.first()).toHaveCSS('outline-style', 'solid');
			await page.keyboard.press('ArrowRight');
			await expect(buttons.nth(1)).toBeFocused();
			await expect(buttons.first()).toHaveAttribute('aria-selected', 'true');
			await page.keyboard.press('Enter');
			await expect(buttons.nth(1)).toHaveAttribute('aria-selected', 'true');
			await expect(buttons.nth(1).locator('..')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(buttons.nth(1)).toHaveCSS('font-weight', '400');
			expect(
				await buttons.nth(1).evaluate(element => getComputedStyle(element.parentElement!, '::after').content),
			).toBe('none');
			if (theme.includes('high-contrast')) {
				await expect(buttons.nth(1).locator('..')).toHaveCSS('outline-style', 'solid');
				await expect(buttons.nth(1).locator('..')).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
			}
			await page.keyboard.press('ArrowDown');
			await expect(input).toBeFocused();
			await categories.evaluate(element =>
				Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)),
			);
			await page.screenshot({ path: testInfo.outputPath(`sessions-search-categories-${locale}-${theme}.png`) });
			await picker
				.locator('.ash-sessions-search-footer')
				.screenshot({ path: testInfo.outputPath(`sessions-search-keycaps-${locale}-${theme}.png`) });
			await input.press('Escape');
		}
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.setViewportSize({ width: 700, height: 650 });
		await search.click();
		const bounds = (await picker.boundingBox())!;
		expect(bounds.x).toBeGreaterThanOrEqual(0);
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(700);
		await page.screenshot({ path: testInfo.outputPath(`sessions-search-${locale}.png`) });
		await picker.getByRole('button', { name: locale === 'en' ? 'Close' : '关闭', exact: true }).click();
		await expect(picker).toHaveCount(0);
		await expect(search).toBeFocused();
		await search.click();
		await page.mouse.click(4, 4);
		await expect(picker).toHaveCount(0);
		await expect(search).toBeFocused();
	});

for (const locale of ['en', 'zh-CN'])
	test(`Workspace mode control aligns with the sidebar and supports keyboard navigation (${locale})`, async ({
		page,
	}, testInfo) => {
		if (locale === 'zh-CN') await page.goto('/sessions.html?locale=zh-CN');
		const modes = page.getByRole('toolbar', {
			name: locale === 'zh-CN' ? '聊天与代码' : 'Chat and Code',
			exact: true,
		});
		const chat = modes.getByRole('button', {
			name: 'Ash',
			exact: true,
		});
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await expect(code).toHaveAttribute('aria-pressed', 'false');
		const sidebar = await page.locator('[data-part="sidebar"]').boundingBox();
		const bounds = await modes.boundingBox();
		expect(bounds!.x + bounds!.width).toBeCloseTo(sidebar!.x + sidebar!.width - 9, 0);
		const history = page.locator('[data-action-id="ash.sessions.back"] button');
		const forward = page.locator('[data-action-id="ash.sessions.forward"] button');
		await expect(history).toBeVisible();
		await expect(forward).toBeVisible();
		await expect(history).toHaveAccessibleName(locale === 'zh-CN' ? '后退' : 'Back');
		await expect(forward).toHaveAccessibleName(locale === 'zh-CN' ? '前进' : 'Forward');
		await expect(history.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'chevron-left-large');
		await expect(forward.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'chevron-right-large');
		await expect(history).toBeDisabled();
		await expect(forward).toBeDisabled();
		const sashes = await page.getByRole('separator').all();
		let resized = false;
		for (const sash of sashes) {
			const box = await sash.boundingBox();
			if (!box || box.height < 200 || Math.abs(box.x - sidebar!.x - sidebar!.width) > 8) continue;
			await sash.focus();
			for (let i = 0; i < 16; i++) await sash.press('ArrowRight');
			resized = true;
			break;
		}
		expect(resized).toBe(true);
		await expect(history).toBeVisible();
		const expandedSidebar = await page.locator('[data-part="sidebar"]').boundingBox();
		const expandedModes = await modes.boundingBox();
		expect(expandedModes!.x + expandedModes!.width).toBeCloseTo(
			expandedSidebar!.x + expandedSidebar!.width - 9,
			0,
		);
		await chat.focus();
		await chat.press('ArrowRight');
		await expect(code).toBeFocused();
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await code.press('Home');
		await expect(chat).toBeFocused();
		await chat.press('End');
		await expect(code).toBeFocused();
		await code.press('ArrowLeft');
		await chat.press('Enter');
		await expect(
			page.locator('.ash-sessions-chat-view:visible .ash-chat-input-editor').getByRole('textbox'),
		).toBeFocused();
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(chat).toHaveCSS('width', '36px');
			await expect(chat).toHaveCSS('height', '28px');
			await expect(chat.locator('.ash-icon')).toHaveCSS('width', '20px');
			if (theme.includes('high-contrast')) {
				await expect(chat).not.toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
			}
			await page.screenshot({ path: testInfo.outputPath(`window-mode-${theme}.png`) });
		}
		await page.setViewportSize({ width: 470, height: 700 });
		await expect(page.locator('[data-part="sidebar"]')).toBeHidden();
		await expect(modes).toBeHidden();
		await page.setViewportSize({ width: 900, height: 700 });
		await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
		await expect(modes).toBeVisible();
		await expect(history).toBeVisible();
		await expect(forward).toBeVisible();
		const narrow = await modes.boundingBox();
		expect(narrow!.x).toBeGreaterThanOrEqual(0);
		expect(narrow!.x + narrow!.width).toBeLessThanOrEqual(900);
		const forwardBounds = (await forward.boundingBox())!;
		expect(forwardBounds.x + forwardBounds.width).toBeLessThanOrEqual(narrow!.x);
		await page.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();
		await expect(modes).toBeHidden();
		await expect(history).toBeVisible();
		await expect(forward).toBeVisible();
	});

for (const locale of ['en', 'zh-CN'])
	test(`Workspace mode switches Chat and Code pages in this window and retains each draft (${locale})`, async ({
		page,
	}, testInfo) => {
		await page.goto(`/sessions.html?locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.getByRole('toolbar', {
			name: locale === 'zh-CN' ? '聊天与代码' : 'Chat and Code',
			exact: true,
		});
		const chat = modes.getByRole('button', {
			name: 'Ash',
			exact: true,
		});
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		const pane = page.locator('.ash-sessions-chat-view:visible').locator(sessionPane);
		const draftWidget = page.locator('.ash-sessions-chat-view:visible .ash-sessions-chat-slot.active [data-untitled-session-id]');
		const root = await page.locator('.ash-sessions-window').elementHandle();
		const url = page.url();
		const pageCount = page.context().pages().length;
		const draft = 'Chat draft before switching modes';
		const codeDraft = 'Code draft before switching modes';
		await pane.locator('.ash-chat-input-editor').getByRole('textbox').focus();
		await page.keyboard.insertText(draft);
		await expect(draftWidget).toHaveAttribute('data-untitled-session-id', /.+/);
		const chatId = await draftWidget.getAttribute('data-untitled-session-id');
		let codeId: string | null = null;
		await expect(chat.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'chat');
		for (const mode of [code, chat]) {
			await mode.click();
			await expect(mode).toHaveAttribute('aria-pressed', 'true');
			await expect(
				pane.locator(mode === code ? '.ash-sessions-chat-input' : '.ash-sessions-native-chat-input'),
			).toBeVisible();
			const sidebar = await page.locator('[data-part="sidebar"]').boundingBox();
			const bounds = await modes.boundingBox();
			expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(sidebar!.x + sidebar!.width);
			const editor = pane.locator('.ash-chat-input-editor');
			if (mode === code) {
				await expect(draftWidget).toHaveAttribute('data-untitled-session-id', /.+/);
				codeId = await draftWidget.getAttribute('data-untitled-session-id');
				expect(codeId).not.toBe(chatId);
				await expect(editor).not.toContainText(draft);
				await editor.getByRole('textbox').focus();
				await page.keyboard.insertText(codeDraft);
				await expect(editor).toContainText(codeDraft);
			} else {
				await expect(draftWidget).toHaveAttribute('data-untitled-session-id', chatId!);
				await expect(editor).toContainText(draft);
				await expect(editor).not.toContainText(codeDraft);
			}
			expect(page.url()).toBe(url);
			expect(page.context().pages()).toHaveLength(pageCount);
			expect(await root!.evaluate(element => element === document.querySelector('.ash-sessions-window'))).toBe(
				true,
			);
		}
		await code.click();
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect(draftWidget).toHaveAttribute('data-untitled-session-id', codeId!);
		await expect(pane.locator('.ash-chat-input-editor')).toContainText(codeDraft);
		await page.screenshot({ path: testInfo.outputPath(`code-page-${locale}.png`) });
		await chat.click();
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await expect(pane.locator('.ash-chat-input-editor')).toContainText(draft);
	});

for (const locale of ['en', 'zh-CN'])
	test(`Sessions sidebar remembers pins by mode (${locale})`, async ({ page }) => {
		await page.goto(`/sessions.html?multiHost&automations=1&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		const modes = page.locator('.ash-window-mode-control');
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		const chat = modes.getByRole('button', { name: 'Ash', exact: true });
		const navigation = page.locator('.ash-sessions-navigation');
		const discussions = navigation.getByRole('button', { name: chinese ? '讨论' : 'Discussions', exact: true });
		const dialog = await customizeSidebar(page);
		await expect(dialog.locator('[data-action-id="sessions.newSession"]')).toHaveCount(0);
		await dialog.getByRole('button', { name: chinese ? '代码' : 'Code', exact: true }).click();
		await expect(dialog.locator('[data-action-id="sessions.newSession"]')).toHaveCount(0);
		await expect(dialog.locator('[data-action-id="sessions.open.symphony"]')).toHaveCount(0);
		await dialog.getByRole('button', { name: chinese ? '从侧栏取消固定 讨论' : 'Unpin Discussions from Sidebar', exact: true }).click();
		await dialog.getByRole('button', { name: chinese ? '将 讨论 固定到侧栏' : 'Pin Discussions to Sidebar', exact: true }).click();
		await page.keyboard.press('Escape');
		await expect(discussions).toHaveCount(0);
		await code.click();
		await expect(discussions).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect(discussions).toBeVisible();
		await discussions.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '从侧栏取消固定' : 'Unpin from Sidebar', exact: true }).click();
		await expect(discussions).toHaveCount(0);
		await chat.click();
		await expect(discussions).toHaveCount(0);
	});

test('Sessions reports browser errors and rejected promises once without rethrowing', async ({ page }) => {
	const messages: string[] = [];
	page.on('console', message => {
		if (message.type() === 'error' && message.text().includes('sessions-runtime-probe'))
			messages.push(message.text());
	});
	await page.evaluate(() => {
		setTimeout(() => {
			throw new Error('sessions-runtime-probe exception');
		}, 0);
		void Promise.reject(new Error('sessions-runtime-probe rejection'));
	});
	await expect
		.poll(() => page.evaluate(() => [...window.ashSessionsIntegration.errors].sort()))
		.toEqual(['Error: sessions-runtime-probe exception', 'Error: sessions-runtime-probe rejection']);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
	await expect(page.locator('.ash-session-changes-editor')).toBeVisible();
	expect(messages).toHaveLength(2);
	expect(runtimeErrors.get(page)).toEqual(messages);
	runtimeErrors.get(page)!.splice(0);
	expect(await page.evaluate(() => window.ashSessionsIntegration.takeErrors().length)).toBe(2);
	expect(await page.evaluate(() => window.ashSessionsIntegration.disposeAndCheckErrorHandler())).toBe(true);
});

for (const locale of ['en', 'zh-CN'])
	test(`Projects keeps global navigation, width and window expansion state (${locale})`, async ({
		page,
	}, testInfo) => {
		if (locale === 'zh-CN') await page.goto('/sessions.html?locale=zh-CN');
		const chinese = locale === 'zh-CN';
		const sidebar = page.locator('[data-part="sidebar"]');
		const navigation = page.locator('.ash-sessions-activity-content');
		const projects = navigation.getByRole('button', { name: chinese ? '项目' : 'Projects', exact: true });
		const toggle = page.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		const width = (await sidebar.boundingBox())!.width;
		await projects.click();
		const surface = page.locator('.ash-projects');
		await expect(surface).toBeVisible();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(sidebar).toBeVisible();
		expect((await sidebar.boundingBox())!.width).toBeCloseTo(width, 0);
		await toggle.focus();
		await page.keyboard.press('Enter');
		await expect(sidebar).toBeHidden();
		await expect(surface).toBeVisible();
		await expect(toggle).toHaveAccessibleName(chinese ? '显示侧边栏' : 'Show sidebar');
		await toggle.focus();
		await page.keyboard.press('Space');
		await expect(sidebar).toBeVisible();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(surface).toBeVisible();
		expect((await sidebar.boundingBox())!.width).toBeCloseTo(width, 0);
		await page.keyboard.press('Enter');
		await page.evaluate(() => window.ashSessionsIntegration.openChat());
		await expect(surface).toBeHidden();
		await expect(sidebar).toBeHidden();
		await toggle.focus();
		await page.keyboard.press('Space');
		await expect(sidebar).toBeVisible();
		await projects.click();
		await expect(surface).toBeVisible();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		expect((await sidebar.boundingBox())!.width).toBeCloseTo(width, 0);
		await page.screenshot({ path: testInfo.outputPath(`projects-navigation-${locale}.png`) });
		const create = surface.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true }).first();
		await expect(create).toHaveCSS('border-radius', '8px');
		await create.focus();
		await page.keyboard.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(
			chinese
				? /在项目卡片上按 Shift\+F10 打开菜单。菜单打开时，按 P 置顶或取消置顶/
				: /Press Shift\+F10 on a project card to open its menu\. While the menu is open, press P to pin or unpin/,
		);
		await page.keyboard.press('Escape');
		await expect(create).toBeFocused();
	});

test('New navigation creates distinct sessions in Code and preserves the previous draft', async ({ page }) => {
	const navigation = page.locator('.ash-sessions-activity-content');
	const pane = page.locator(activeSessionPane);
	const draftWidget = page.locator('.ash-sessions-chat-slot.active [data-untitled-session-id]');
	const draft = 'Retained draft before New';
	const original = await draftWidget.getAttribute('data-untitled-session-id');
	await pane.locator('.ash-chat-input-editor').getByRole('textbox').focus();
	await page.keyboard.type(draft);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await navigation.getByRole('button', { name: 'New Session', exact: true }).click();
	const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
	await expect(list.getByRole('tree')).toBeVisible();
	await expect(list.getByRole('listbox', { includeHidden: true })).toHaveCount(0);
	await expect(draftWidget).not.toHaveAttribute('data-untitled-session-id', original!);
	const first = await draftWidget.getAttribute('data-untitled-session-id');
	await expect(pane.locator('.chat-composer')).toBeVisible();
	await expect(pane.locator('.ash-chat-input-editor').getByRole('textbox')).toBeFocused();
	await expect(pane.locator('.ash-chat-input-editor')).not.toContainText(draft);
	// Empty drafts are discarded when the next session opens.
	const codeDraft = 'Keep this Code draft';
	await page.keyboard.insertText(codeDraft);
	await expect(pane.locator('.ash-chat-input-editor')).toContainText(codeDraft);
	await navigation.getByRole('button', { name: 'New Session', exact: true }).click();
	await expect(draftWidget).not.toHaveAttribute('data-untitled-session-id', first!);
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(draftWidget).toHaveAttribute('data-untitled-session-id', first!);
	await expect(pane.locator('.ash-chat-input-editor')).toContainText(codeDraft);
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(draftWidget).toHaveAttribute('data-untitled-session-id', original!);
	await expect(pane.locator('.ash-chat-input-editor')).toContainText(draft);
	await page.getByRole('button', { name: 'Forward', exact: true }).click();
	await expect(draftWidget).toHaveAttribute('data-untitled-session-id', first!);
	await expect(pane.locator('.ash-chat-input-editor')).toContainText(codeDraft);
});

test('Sessions can directly dispose and recreate a restored window without capturing released editor grids', async ({
	page,
}) => {
	const code = page.getByRole('toolbar', { name: 'Chat and Code', exact: true }).getByRole('button', { name: 'Code', exact: true });
	const changes = page.locator('[data-editor-tool="files"] .ash-session-changes-editor');
	for (let attempt = 0; attempt < 2; attempt++) {
		await code.click();
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		if (!await changes.isVisible()) {
			await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		}
		await expect(changes).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(page.locator('.ash-sessions-window')).toHaveCount(1);
		await expect(page.locator('[data-action-id="sessions.newSession"] button')).toBeVisible();
	}
});

for (const locale of ['en', 'zh-CN'])
	test(`Automations management stays selected through window restoration and yields to explicit navigation (${locale})`, async ({
		page,
	}) => {
		await page.goto(`/sessions.html?multiHost&automations=1&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		const activity = page.locator('.ash-sessions-activity-content');
		const scheduledLabel = chinese ? '定时任务' : 'Scheduled';
		const newSession = activity.getByRole('button', { name: chinese ? '新建会话' : 'New Session', exact: true });
		const manage = activity.getByRole('button', { name: scheduledLabel, exact: true });
		const custom = page.locator('[data-part="customview"]');
		const scheduled = custom.locator('[data-custom-view-id="sessions.customView.scheduled"]');
		const activeDraft = page.locator('.ash-sessions-chat-slot.active [data-untitled-session-id]');
		const code = page
			.locator('.ash-window-mode-control')
			.getByRole('button', { name: 'Code', exact: true });
		await code.click();
		await expect(activeDraft).toHaveAttribute('data-untitled-session-id', /.+/);
		let previousDraft = await activeDraft.getAttribute('data-untitled-session-id');
		await expect(manage.locator('[data-ash-icon-id="hourglass"]')).toBeVisible();
		await expect(manage).not.toHaveAttribute('aria-current', 'page');
		await manage.press('Enter');
		await expect(scheduled).toBeVisible();
		await expect(scheduled).toHaveAccessibleName(scheduledLabel);
		await expect(manage).toHaveAttribute('aria-current', 'page');
		for (const part of ['sessions', 'editor', 'auxiliarybar', 'panel'])
			await expect(page.locator(`[data-part="${part}"]:visible`)).toHaveCount(0);
		await page.screenshot({ path: test.info().outputPath('automations-independent-page.png') });
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('.ash-sessions-list-item.selected')).toHaveCount(0);
		for (let attempt = 0; attempt < 2; attempt++) {
			await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
			await expect(scheduled).toBeVisible();
			await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
			await expect(manage).toHaveAttribute('aria-current', 'page');
			await expect(code).toHaveAttribute('aria-pressed', 'true');
			await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
			await newSession.click();
			await expect(custom).toBeHidden();
			await expect(code).toHaveAttribute('aria-pressed', 'true');
			await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
			await expect(activeDraft).toHaveAttribute('data-untitled-session-id', /.+/);
			await expect(activeDraft).not.toHaveAttribute('data-untitled-session-id', previousDraft!);
			previousDraft = await activeDraft.getAttribute('data-untitled-session-id');
			await expect(manage).not.toHaveAttribute('aria-current', 'page');
			await manage.click();
			await expect(scheduled).toBeVisible();
			await expect(manage).toHaveAttribute('aria-current', 'page');
			await expect(scheduled.getByRole('heading', { name: scheduledLabel, exact: true })).toBeVisible();
		}
		const chat = page
			.locator('.ash-window-mode-control')
			.getByRole('button', { name: 'Ash', exact: true });
		await chat.click();
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await expect(custom).toBeHidden();
		await expect(page.locator('.ash-sessions-chat-view:visible .ash-sessions-native-chat-input')).toBeVisible();
		await expect(manage.locator('[data-ash-icon-id="hourglass"]')).toBeVisible();
		await manage.click();
		await expect(scheduled).toBeVisible();
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await expect(manage).toHaveAttribute('aria-current', 'page');
		await page.screenshot({ path: test.info().outputPath('scheduled-chat.png') });
	});

test('Code adds a second group on Split Down and restores it after a project and Chat', async ({ page }) => {
	// Keep both labels in the lower strip visible when the Files dock is open.
	await page.setViewportSize({ width: 1920, height: 960 });
	await page.goto('/sessions.html?emptyEditorArea&projectCreation&codeProjectPrimary');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const code = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
	await code.click();
	await page.getByRole('button', { name: 'Toggle Side Panel', pressed: false }).click();
	const groups = page.locator('.ash-desktop-editor .ash-editor-group');
	await expect(groups).toHaveCount(1);
	await page.getByRole('toolbar', { name: 'Add Tab' }).getByRole('button', { name: 'Files', exact: true }).click();
	const files = page.getByRole('tab', { name: 'Files', exact: true });
	await expect(files).toHaveCount(1);
	await expect(groups).toHaveCount(1);
	await new QuickAccess(page).runCommand('workbench.action.splitEditorDown');
	await expect(groups).toHaveCount(2);
	await expect(files).toHaveCount(2);
	await page.evaluate(() => window.ashSessionsIntegration.openTerminalTab!());
	const terminal = page.getByRole('tab', { name: 'Fixture Terminal' });
	const upperFiles = page.locator('.ash-sessions-titlebar-editor-region').getByRole('tab', { name: 'Files', exact: true });
	const lowerFiles = groups.last().getByRole('tab', { name: 'Files', exact: true });
	const verifySplit = async () => {
		await expect(groups).toHaveCount(2);
		await expect(terminal).toHaveAttribute('aria-selected', 'true');
		await expect(upperFiles).toHaveAttribute('aria-selected', 'true');
		await expect(lowerFiles).toHaveAttribute('aria-selected', 'false');
		const [upper, lower] = await groups.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
		expect(upper.bottom).toBeLessThanOrEqual(lower.top);
		expect(upper.width).toBe(lower.width);
	};
	await verifySplit();
	await lowerFiles.click();
	await expect(terminal).toHaveAttribute('aria-selected', 'false');
	await expect(upperFiles).toHaveAttribute('aria-selected', 'true');
	await terminal.click();
	await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
	await page.locator('.ash-projects-view').getByRole('button', { name: 'Code project', exact: true }).click();
	await page.getByRole('tab', { name: 'Context', exact: true }).click();
	await expect(terminal).toBeHidden();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await verifySplit();
	await page.evaluate(() => window.ashSessionsIntegration.openChat());
	await expect(groups).toHaveCount(1);
	await expect(terminal).toHaveCount(0);
	await code.click();
	await verifySplit();
	await upperFiles.press('Delete');
	await expect(groups).toHaveCount(1);
	await expect(terminal).toHaveAttribute('aria-selected', 'true');
	await expect(files).toHaveCount(1);
});

test('Code defaults stay in document groups after opening the Trace editor', async ({ page }) => {
	await new QuickAccess(page).runCommand('workbench.action.chat.openAgentDebugPanel');
	await expect(page.locator('.ash-chat-debug')).toBeVisible();
	const navigation = page.locator('.ash-sessions-activity-content');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await page.getByRole('button', { name: 'Toggle Side Panel', pressed: false }).click();
	const tools = page.getByRole('toolbar', { name: 'Add Tab' });
	await expect(tools.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
	await expect(tools.getByRole('button', { name: 'Changes', exact: true })).toBeVisible();
	await tools.getByRole('button', { name: 'Files', exact: true }).click();
	await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(navigation.getByRole('button', { name: 'Trace', exact: true })).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.chat.openAgentDebugPanel');
	await expect(page.locator('.ash-chat-debug')).toBeVisible();
	await expect(page.locator('.ash-chat-debug').locator('.ash-editor-title-control')).toHaveCount(0);
});

for (const locale of ['en', 'zh-CN'])
	test(`Chat and Code show sidebar conversations without editor tabs (${locale})`, async ({ page }, testInfo) => {
		await page.goto(`/sessions.html?locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		const navigation = page.locator('.ash-sessions-activity-content');
		const conversations = page.locator('.ash-sessions-chat-view:visible');
		const pane = conversations.locator(sessionPane);
		const input = pane.locator('.ash-chat-input-editor').getByRole('textbox');
		const draft = 'Synthetic retained conversation draft';
		const selectedTitle = await pane.getAttribute('aria-label');
		const retainedGrid = await conversations.locator('.ash-sessions-chat-grid').elementHandle();
		const draftWidget = conversations.locator('.ash-sessions-chat-slot.active [data-untitled-session-id]');
		await expect(draftWidget).toHaveAttribute('data-untitled-session-id', /.+/);
		const chatId = await draftWidget.getAttribute('data-untitled-session-id');
		await expect(pane).toHaveCount(1);
		await input.focus();
		await page.keyboard.type(draft);

		for (const entry of ['Code', chinese ? '新建' : 'New']) {
			if (entry === (chinese ? '新建' : 'New')) {
				await page.evaluate(() => window.ashSessionsIntegration.openChat());
			} else {
				await page
					.locator('.ash-window-mode-control')
					.getByRole('button', { name: entry, exact: true })
					.press('Enter');
			}
			await expect(pane).toHaveCount(1);
			await expect(conversations.getByRole('tab')).toHaveCount(0);
			await expect(conversations.locator('.ash-editor-group, .ash-editor-title-control')).toHaveCount(0);
			await expect(pane).not.toHaveAttribute('aria-labelledby');
			expect(
				await retainedGrid!.evaluate(
					element => element.isConnected && element === document.querySelector('.ash-sessions-chat-grid'),
				),
			).toBe(true);
			// The grid stays mounted. Each mode attaches its own conversation and input.
			if (entry === 'Code') {
				await expect(draftWidget).not.toHaveAttribute('data-untitled-session-id', chatId!);
				await expect(pane.locator('.ash-chat-input-editor')).not.toContainText(draft);
			} else {
				await expect(draftWidget).toHaveAttribute('data-untitled-session-id', chatId!);
				await expect(pane).toHaveAttribute('aria-label', selectedTitle!);
				await expect(pane.locator('.ash-chat-input-editor')).toContainText(draft);
			}
			await input.focus();
			await expect(input).toBeFocused();
			const bounds = await conversations.evaluate(element => {
				const group = element.querySelector('.ash-sessions-chat-grid')!.getBoundingClientRect();
				const chat = element.querySelector('.ash-sessions-chat-slot')!.getBoundingClientRect();
				return { topInset: chat.top - group.top, heightDifference: group.height - chat.height };
			});
			expect(bounds).toEqual({ topInset: 0, heightDifference: 0 });
			await page.screenshot({ path: testInfo.outputPath(`conversation-${entry}-${locale}.png`) });
		}
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.setViewportSize({ width: 900, height: 700 });
		await expect(conversations.getByRole('tab')).toHaveCount(0);
		await expect(input).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath(`conversation-without-tabs-${locale}.png`) });
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(draftWidget).toHaveAttribute('data-untitled-session-id', /.+/);
		const closedIdentity = await draftWidget.getAttribute('data-untitled-session-id');
		expect(closedIdentity).not.toBe(chatId);
		await input.focus();
		await page.keyboard.insertText('Draft to close');
		await expect(pane.locator('.ash-chat-input-editor')).toContainText('Draft to close');
		const quickAccess = new QuickAccess(page);
		await quickAccess.open('>sessionsViewPane.closeSession');
		await quickAccess.select(chinese ? '关闭会话' : 'Close Session');
		await expect(draftWidget).not.toHaveAttribute('data-untitled-session-id', closedIdentity!);
		await expect(pane.locator('.ash-chat-input-editor')).not.toContainText('Draft to close');
		await expect
			.poll(() =>
				page.evaluate(identity => {
					const state = JSON.parse(localStorage.getItem('ash.storage.workspace.sessions')!);
					return state.entries[`sessions.inputDraft:untitled:${identity}`];
				}, closedIdentity),
			)
			.toBeUndefined();
	});

test('startup ignores retired draft keys and preserves a current draft', async ({ page }) => {
	await page.addInitScript(target => {
		localStorage.setItem(
			'ash.storage.workspace.sessions',
			JSON.stringify({
				version: 1,
				entries: {
					'sessions.draftState:broken': { value: '{broken', target },
					'sessions.codeDraftState:untitled:legacy': {
						value: JSON.stringify({ mode: 'agent', text: 'retired draft', contexts: [] }),
						target,
					},
					'sessions.inputDraft:untitled:saved': {
						value: JSON.stringify({ state: JSON.stringify({ text: '/swarm Review this project', contexts: [] }) }),
						target,
					},
				},
			}),
		);
	}, 'machine' satisfies `${StorageTarget.MACHINE}`);
	await page.evaluate(() => window.ashSessionsIntegration.disposeAndCheckErrorHandler());
	await page.reload();
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await expect(
		page
			.getByRole('region', { name: 'Notifications', exact: true })
			.getByText(/^Could not restore the Chat draft:/u),
	).toHaveCount(0);
	const feedback = page.locator('.ash-sessions-window > .ash-feedback-host');
	await expect(feedback).toHaveCSS('position', 'absolute');
	await expect(feedback).toHaveAttribute('data-notification-position', 'bottom-right');
	await expect(feedback).toHaveCSS('bottom', '12px');
	const placement = await feedback.evaluate(element => {
		const host = element.parentElement!.getBoundingClientRect();
		const bounds = element.getBoundingClientRect();
		return { right: host.right - bounds.right, bottom: host.bottom - bounds.bottom };
	});
	expect(placement).toEqual({ right: 12, bottom: 12 });
	await expect(page.locator('[data-action-id="sessions.newSession"] button')).toBeVisible();
	expect(await page.evaluate(() => window.ashSessionsIntegration.disposeAndCheckErrorHandler())).toBe(true);
	const entries = await page.evaluate(
		() => JSON.parse(localStorage.getItem('ash.storage.workspace.sessions')!).entries,
	);
	expect(entries['sessions.draftState:broken'].value).toBe('{broken');
	expect(entries['sessions.inputDraft:untitled:legacy']).toBeUndefined();
	const input = JSON.parse(entries['sessions.inputDraft:untitled:saved'].value);
	expect(input.attachments).toBeUndefined();
	expect(JSON.parse(input.state)).toEqual({
		text: '/swarm Review this project',
		contexts: [],
	});
});

test('Artifacts canvas responds to wheel, drag and keyboard input', async ({ page }) => {
	const creator = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
	await creator.click();
	await expect(creator.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'library');
	await expect(creator).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('.ash-sessions-list:visible')).toBeVisible();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	await expect(canvas).toBeVisible();
	const tools = canvas.getByRole('toolbar', { name: 'Canvas tools', exact: true });
	const split = tools.getByRole('button', { name: 'Selection tools', exact: true });
	await expect(split).toHaveCSS('width', '20px');
	await expect(split).toHaveCSS('height', '32px');
	await expect(split).toHaveCSS('padding', '0px 2px');
	const tool = tools.getByRole('button', { name: 'Select (V)', exact: true });
	await expect(tool).toHaveCSS('width', '32px');
	await tool.hover();
	await expect(tool).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	const world = canvas.locator('.ash-canvas-world');
	const worldTransform = () => world.evaluate(element => (element as HTMLElement).style.transform);
	await expect.poll(worldTransform).toBe('translate(0px, 0px) scale(1)');
	const bounds = (await canvas.boundingBox())!;
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.wheel(0, 120);
	await expect.poll(worldTransform).toBe('translate(0px, -120px) scale(1)');
	await page.mouse.down();
	await page.mouse.move(x + 60, y + 40, { steps: 2 });
	await page.mouse.up();
	await expect.poll(worldTransform).toBe('translate(60px, -80px) scale(1)');
	await canvas.click();
	await page.keyboard.press('0');
	await page.keyboard.press('ArrowLeft');
	await expect.poll(worldTransform).toBe('translate(60px, 0px) scale(1)');
	await page.getByRole('button', { name: 'New Chat', exact: true }).click();
	await expect(canvas).toBeHidden();
});

test('Code binds the selected project folder and lists associated conversations under the project', async ({ page }) => {
	await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&environmentSetup&locale=zh-CN');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	const sidebar = page.locator('.ash-sessions-list');
	await expect(sidebar.locator('[data-row-order-id][data-parent-project-id="search-project"]')).toContainText('Task from Host A');
	await expect(sidebar.locator('[data-row-order-id][data-parent-section="recent"]').filter({ hasText: 'Task from Host B' })).toBeVisible();
	await expect(sidebar.getByRole('button', { name: 'Search project fixture', exact: true })).toBeVisible();
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	const chooser = page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker');
	await expect(chooser).toContainText('选择项目');
	await chooser.press('ArrowDown');
	await page.getByRole('menuitemradio', { name: 'Search project fixture', exact: true }).click();
	await expect(chooser).toContainText('Search project fixture');
	const recentProjects = page.getByRole('group', { name: '最近打开的项目', exact: true });
	const recentProject = recentProjects.getByRole('button', { name: 'host-a', exact: true });
	await expect(recentProject).toHaveAttribute('aria-pressed', 'true');
	const chooseEnvironment = page.getByRole('button', { name: '选择环境', exact: true });
	await recentProjects.getByRole('button').last().press('Tab');
	await expect(chooseEnvironment).toBeFocused();
	await chooseEnvironment.press('Enter');
	const environment = page.getByRole('dialog', { name: '新建环境', exact: true });
	await expect(environment).toHaveAttribute('popover', 'manual');
	const name = environment.getByRole('textbox', { name: '名称', exact: true });
	await name.click();
	await expect(name).toBeFocused();
	const dialogBounds = (await environment.boundingBox())!;
	await page.mouse.click(dialogBounds.x / 2, dialogBounds.y / 2);
	await expect(environment).toBeHidden();
	await expect(chooseEnvironment).toBeFocused();
	await chooseEnvironment.press('Enter');
	await expect(environment).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(chooseEnvironment).toBeFocused();
	const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor').getByRole('textbox');
	await input.focus();
	await page.keyboard.insertText('Draft for the selected project');
	await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-send-action')).toBeEnabled();
	await expect(sidebar.locator('[data-item^="untitled:"]')).toHaveCount(0);
	await expect(input).toBeFocused();
	const titlebar = page.locator('.ash-sessions-titlebar-widget');
	await expect(titlebar).toBeHidden();
	await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A', true));
	await input.focus();
	await page.keyboard.insertText('Start without a model reply');
	await expect(sidebar.locator('[data-item^="untitled:"]')).toHaveCount(0);
	await input.press('Enter');
	await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions.map(request => request.text)))
		.toContain('Start without a model reply');
	await expect(sidebar.locator('[data-row-order-id][data-parent-section="recent"]')).toHaveCount(2);
	await expect(sidebar.locator('[data-row-order-id][data-parent-project-id="search-project"]')).toContainText('Task from Host A');
	await expect(titlebar.getByRole('button', { name: /^更多会话操作/u })).toBeVisible();
	await expect(sidebar.locator('[data-item^="untitled:"]')).toHaveCount(0);
});

test('Code keeps saved conversations without a workspace in Recents', async ({ page }) => {
	await page.goto('/sessions.html?multiHost&directorylessSession');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const sidebar = page.locator('.ash-sessions-list');
	const mode = page.locator('.ash-window-mode-control');
	const legacy = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
	const recent = sidebar.locator('[data-row-order-id][data-parent-section="recent"]').filter({ hasText: 'Task from Host B' });
	const legacyPane = page.locator('.ash-sessions-chat-slot').getByRole('region', { name: 'Task from Host B', exact: true });
	// A missing workspace does not change the mode that created the session.
	await expect(legacy).toBeHidden();
	await mode.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(sidebar.getByRole('button', { name: 'Task from Host A', exact: true })).toBeVisible();
	await expect(recent).toBeVisible();
	await legacy.click();
	await expect(legacyPane).toBeVisible();

	await mode.getByRole('button', { name: 'Ash', exact: true }).click();
	await expect(legacy).toBeHidden();
	await expect(legacyPane).toBeHidden();
	await mode.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(recent).toBeVisible();
	await expect(legacyPane).toBeVisible();
});

test('multiple Agent hosts keep equal backend IDs, model scopes and retained Code/Cowork drafts isolated', async ({
	page,
}) => {
	await page.goto('/sessions.html?multiHost');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const sidebar = page.locator('.ash-sessions-list');
	await expect(sidebar.locator('[data-project-id]')).toHaveCount(0);
	await expect(sidebar.locator('[data-section=recent] > h3 button')).toHaveAccessibleName('Recents');
	await sidebar.getByRole('button', { name: 'Task from Host A', exact: true }).click();
	await sidebar.getByRole('button', { name: 'Task from Host B', exact: true }).click();
	await expect
		.poll(() =>
			page.evaluate(() =>
				window.ashSessionsIntegration
					.multiHost!.calls.filter(call => call.method === 'subscribe')
					.map(call => call.host),
			),
		)
		.toEqual(expect.arrayContaining(['Host A', 'Host B']));
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(sidebar.getByRole('heading', { name: 'Recents', exact: true })).toBeVisible();
	await expect(sidebar.getByRole('button', { name: 'Task from Host A', exact: true })).toBeVisible();
	await expect(sidebar.getByRole('button', { name: 'Task from Host B', exact: true })).toBeVisible();
	await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A', true));
	const active = page.locator('.ash-sessions-chat-slot.active');
	await active.locator('.stanza-editor-input').focus();
	await page.keyboard.insertText('Private Host A draft');
	await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B', true));
	await active.locator('.stanza-editor-input').focus();
	await page.keyboard.insertText('Private Host B draft');
	await expect(active).toContainText('Host B model');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await expect(sidebar.locator('[data-item^="untitled:"]')).toHaveCount(0);
	const openDraft = async (name: RegExp) => {
		await page.locator('[data-action-id="sessions.search"] button').click();
		await page.getByRole('dialog', { name: 'Search', exact: true }).getByRole('option', { name }).click();
	};
	await openDraft(/Host A draft/);
	await expect(active.locator('.stanza-editor-line-text')).toContainText('Private Host A draft');
	await expect(active).toContainText('Host A model');
	await page.evaluate(() => window.ashSessionsIntegration.openChat());
	await expect(active.locator('.stanza-editor-line-text')).toContainText('Private Host A draft');
	// Cowork has its own model preference; choose from the captured host's real catalog.
	await active.locator('.ash-chat-input-model-action').click();
	const modelPicker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	const automaticModel = modelPicker.getByRole('switch', { name: 'Auto', exact: true });
	if (await automaticModel.isChecked()) await automaticModel.press('Space');
	await expect(automaticModel).toHaveAttribute('aria-checked', 'false');
	await expect(modelPicker.getByRole('menuitemradio')).toHaveCount(1);
	await modelPicker.getByRole('menuitemradio', { name: 'Host A model', exact: true }).click();
	await expect(active).toContainText('Host A model');
	await openDraft(/Host B draft/);
	await expect(active.locator('.stanza-editor-line-text')).toContainText('Private Host B draft');
	await active.locator('.ash-chat-input-model-action').click();
	if (await automaticModel.isChecked()) await automaticModel.press('Space');
	await expect(automaticModel).toHaveAttribute('aria-checked', 'false');
	await expect(modelPicker.getByRole('menuitemradio')).toHaveCount(1);
	await modelPicker.getByRole('menuitemradio', { name: 'Host B model', exact: true }).click();
	await expect(active).toContainText('Host B model');
	await page.evaluate(() => window.ashSessionsIntegration.multiHost!.disconnect('Host A'));
	await expect(sidebar.getByRole('button', { name: 'Task from Host A', exact: true })).toHaveCount(0);
	await expect(sidebar.getByRole('button', { name: 'Task from Host B', exact: true })).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(() =>
				window.ashSessionsIntegration.multiHost!.calls.every(
					call => call.sessionId === 'same' && call.threadId === 'same',
				),
			),
		)
		.toBe(true);
});

test('the environment picker and Connections settings share saved SSH records', async ({ page }) => {
	await page.goto('/sessions.html?remoteManagement&locale=zh-CN');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	const active = page.locator('.ash-sessions-chat-slot.active');
	const draft = active.locator('[data-untitled-session-id]');
	const draftId = await draft.getAttribute('data-untitled-session-id');
	const environment = active.getByRole('button', { name: '运行位置：此电脑' });
	const connections = page.getByRole('region', { name: '设置', exact: true });
	await environment.press('ArrowDown');
	const environmentMenu = page.locator('.ash-sessions-environment-menu');
	await expect(environmentMenu.getByRole('menuitemradio', { name: '此电脑', exact: true })).toHaveAttribute('aria-checked', 'true');
	await expect(environmentMenu.getByRole('menuitemradio', { name: /build-server/ })).toContainText('未连接');
	await expect(environmentMenu.getByRole('separator')).toHaveCount(2);
	await expect(environmentMenu.getByRole('menuitemradio', { name: /^WSL/ })).toHaveCount(0);
	await environmentMenu.getByRole('menuitem', { name: '远程', exact: true }).press('ArrowRight');
	await expect(page.getByRole('menuitem', { name: 'Ash 隧道', exact: true })).toBeVisible();
	await page.getByRole('menuitem', { name: 'SSH', exact: true }).click();
	const ssh = page.getByRole('dialog', { name: '新建 SSH 连接' });
	await ssh.getByRole('textbox', { name: '连接名称' }).fill('new-server');
	await ssh.getByRole('textbox', { name: 'OpenSSH 主机别名' }).fill('new.example');
	await ssh.getByRole('textbox', { name: '工作区绝对路径' }).fill('/srv/new');
	await ssh.getByRole('button', { name: '保存', exact: true }).click();
	await expect(environmentMenu.getByRole('menuitemradio', { name: /new-server/ })).toContainText('未连接');
	await expect(environmentMenu.getByRole('menuitem', { name: /管理已连接宿主/ })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(connections).toHaveCount(0);
	await expect(environment).toBeFocused();
	await new QuickAccess(page).runCommand('sessions.action.manageAgentHosts');
	await expect(connections.locator('[data-settings-tree-item-id="sessions.connections.ssh.build-server"]')).toContainText('build.example');
	await expect(connections.locator('[data-settings-tree-item-id="sessions.connections.ssh.new-server"]')).toContainText('new.example');
	await page.keyboard.press('Escape');
	await expect(draft).toHaveAttribute('data-untitled-session-id', draftId!);
	await expect(environment).toBeVisible();
});

test('saved Tunnel environments survive reload and ask for a fresh authenticated URL', async ({ page }) => {
	await page.goto('/sessions.html?remoteManagement');
	const openEnvironment = async () => {
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await page.getByRole('button', { name: 'Run on: This Computer' }).press('ArrowDown');
	};
	await openEnvironment();
	const menu = page.locator('.ash-sessions-environment-menu');
	await menu.getByRole('menuitem', { name: 'Remote', exact: true }).press('ArrowRight');
	await page.getByRole('menuitem', { name: 'Ash Tunnel', exact: true }).click();
	const password = page.locator('input[type="password"]:visible');
	const ticket = 'a'.repeat(64);
	await password.fill(`http://127.0.0.1:47123/#ash-ticket=${ticket}`);
	await password.press('Enter');
	await expect(menu.getByRole('menuitemradio', { name: /Ash Tunnel \(47123\)/ })).toBeVisible();
	const profileStorage = await page.evaluate(() => Object.keys(localStorage)
		.filter(key => key.startsWith('ash.storage.profile.')).map(key => localStorage.getItem(key)).join(''));
	expect(profileStorage).toContain('http://127.0.0.1:47123/');
	expect(profileStorage).not.toContain(ticket);

	await page.reload();
	await openEnvironment();
	const saved = menu.getByRole('menuitemradio', { name: /Ash Tunnel \(47123\)/ });
	await expect(saved).toContainText('Disconnected');
	await saved.click();
	await expect(page.getByText('Paste the authenticated Ash Tunnel URL for Ash Tunnel (47123)', { exact: true })).toBeVisible();
	await expect(password).toHaveValue('');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: 'Run on: This Computer' })).toBeVisible();
	await new QuickAccess(page).runCommand('sessions.action.manageAgentHosts');
	const connections = page.getByRole('region', { name: 'Settings', exact: true });
	const record = connections.locator('[data-settings-tree-item-id="sessions.connections.tunnel.47123"]');
	await expect(record).toContainText('Host offline');
	await record.getByRole('button', { name: 'Delete: Ash Tunnel (47123)', exact: true }).click();
	await page.getByRole('dialog').filter({ hasText: 'Delete saved connection Ash Tunnel (47123)?' }).getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(record).toHaveCount(0);
	await sessionsSettingsCloseButton(connections).click();
	await page.getByRole('button', { name: 'Run on: This Computer' }).press('ArrowDown');
	await expect(saved).toHaveCount(0);
});

test('the environment menu offers WSL when discovery finds a distribution', async ({ page }) => {
	await page.goto('/sessions.html?remoteManagement&wsl');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await page.getByRole('button', { name: 'Run on: This Computer' }).press('ArrowDown');
	const ubuntu = page.locator('.ash-sessions-environment-menu').getByRole('menuitemradio', { name: 'WSL: Ubuntu', exact: true });
	await ubuntu.click();
	await expect(page.getByText('Workspace in Ubuntu', { exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
});

test('the new Session composer keeps its pickers and dictation in keyboard navigation', async ({ page }) => {
	await page.goto('/sessions.html?multiHost&locale=en&speechProvider');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	const picker = page.locator('.ash-sessions-chat-slot.active').getByRole('button', { name: /^Run on:/ });
	await picker.press('ArrowDown');
	const menu = page.locator('.ash-sessions-environment-menu');
	await expect(menu.locator('.ash-action-widget-filter input')).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(picker).toBeFocused();
	await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(picker).toHaveCSS('outline-style', 'solid');
	const foreground = await picker.evaluate(button => getComputedStyle(button).color);
	await expect(picker).toHaveCSS('outline-color', foreground);
	// Observe the trigger during activation, before the menu moves focus to its search box.
	const pointerFocusVisible = await picker.evaluateHandle(button => {
		const states: boolean[] = [];
		button.addEventListener('mousedown', () => states.push(button.matches(':focus-visible')), { once: true });
		return states;
	});
	await picker.click();
	expect(await pointerFocusVisible.jsonValue()).toEqual([false]);
	await pointerFocusVisible.dispose();
	await expect(menu.locator('.ash-action-widget-filter input')).toBeFocused();
	await page.mouse.click(600, 200);
	await expect(menu).toHaveCount(0);
	await expect(picker).toBeFocused();
	await expect(picker).toHaveCSS('outline-style', 'none');
	await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

	const workspace = page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker');
	await page.keyboard.press('Tab');
	await expect(workspace).toBeFocused();
	await expect(workspace).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	const workspaceForeground = await workspace.evaluate(button => getComputedStyle(button).color);
	await expect(workspace).toHaveCSS('outline-color', workspaceForeground);
	await page.keyboard.press('Shift+Tab');
	await expect(picker).toBeFocused();

	await workspace.click();
	await expect(workspace).toHaveAttribute('aria-expanded', 'true');
	const workspaceSearch = page.locator('.ash-action-widget-filter input');
	await expect(workspaceSearch).toBeFocused();
	await workspaceSearch.fill('New project');
	await workspaceSearch.press('ControlOrMeta+ArrowDown');
	await expect(page.getByRole('menuitem', { name: 'New project', exact: true })).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(workspaceSearch).toBeFocused();
	await expect(workspaceSearch).toHaveValue('New project');
	await workspaceSearch.press('ArrowDown');
	await page.keyboard.press('o');
	await expect(workspaceSearch).toBeFocused();
	await expect(workspaceSearch).toHaveValue('o');
	await workspaceSearch.press('Escape');
	await expect(workspaceSearch).toHaveValue('');
	await expect(workspaceSearch).toBeFocused();
	await workspaceSearch.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionstart')));
	await workspaceSearch.fill('no matching workspace');
	await expect(page.getByRole('menuitem', { name: 'New project', exact: true })).toBeVisible();
	await workspaceSearch.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend')));
	await expect(page.getByRole('menuitem', { name: 'New project', exact: true })).toHaveCount(0);
	await page.mouse.click(600, 200);
	await expect(workspace).toHaveAttribute('aria-expanded', 'false');
	await expect(workspace).toBeFocused();
	await expect(workspace).toHaveCSS('outline-style', 'none');

	await picker.press('ArrowDown');
	await expect(menu.locator('.ash-action-widget-filter input')).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(menu).toHaveCount(0);
	await expect(workspace).toBeFocused();
	await workspace.press('ArrowDown');
	await expect(workspaceSearch).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(workspace).toHaveAttribute('aria-expanded', 'false');
	await expect(picker).toBeFocused();

	const active = page.locator('.ash-sessions-chat-slot.active');
	const add = active.getByRole('button', { name: 'Add context', exact: true });
	const permission = page.getByRole('menuitem', { name: 'Permission mode', exact: true });
	const plus = add.locator('[data-ash-icon-id="add-large"]');
	const hand = add.locator('[data-ash-icon-id="hand"]');
	await expect(active.locator('.ash-sessions-permission-mode, .ash-chat-input-permission-picker')).toHaveCount(0);
	await expect(add).toHaveAccessibleDescription('Permissions: Manual');
	await expect(hand).toBeVisible();
	await add.click();
	await expect(permission).toHaveAccessibleDescription('Manual');
	await permission.press('ArrowRight');
	const modes = page.getByRole('menu', { name: 'Permission mode', exact: true });
	await expect(modes.getByRole('menuitemradio', { checked: true })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(modes.getByRole('menuitemradio', { name: 'Bypass permissions' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(permission).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(modes).toBeHidden();

	const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor').getByRole('textbox');
	await input.focus();
	await page.keyboard.press('Tab');
	await expect(add).toBeFocused();
	await expect(plus).toBeVisible();
	await expect(hand).toBeHidden();
	await page.keyboard.press('Tab');
	await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-model-action')).toBeFocused();
	await page.keyboard.press('Tab');
	const dictation = page.locator('.ash-sessions-chat-slot.active [data-action-id="workbench.action.chat.toggleSpeechToText"] .ash-chat-input-mic-action');
	await expect(dictation).toBeFocused();
	const actions = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-toolbars.ash-chat-input-inline-toolbar');
	const send = actions.locator('.ash-chat-input-send-action');
	const voice = actions.getByRole('button', { name: 'Voice chat', exact: true });
	await expect(voice).toBeDisabled();
	await expect(voice.locator('[data-ash-icon-id="voice-mode"]')).toBeVisible();
	await expect(send).toHaveCount(0);
	await page.keyboard.press('Tab');
	await expect(picker).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(workspace).toBeFocused();
	await add.press('Enter');
	await permission.press('ArrowRight');
	await page.keyboard.press('Home');
	await expect(modes.getByRole('menuitemradio', { name: 'Auto' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(add).toHaveAccessibleDescription('Permissions: Auto');
	await add.click();
	await expect(permission).toHaveAccessibleDescription('Auto');
	await permission.click();
	await expect(modes.getByRole('menuitemradio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true');
	await modes.getByRole('menuitemradio', { name: 'Manual' }).click();
	await expect(modes).toBeHidden();
	await expect(hand).toBeVisible();
	await input.focus();
	await page.keyboard.insertText('Draft');
	await expect(voice).toBeVisible();
	await expect(send.locator('[data-ash-icon-id="arrow-up"]')).toBeVisible();
	await expect(send).toBeDisabled();
	await expect(send).toHaveClass(/ash-button-primary/);
	await expect(workspace).toHaveAccessibleName('Choose project');
	await input.press('Enter');
	await expect(page.locator('.ash-sessions-chat-slot.active .stanza-editor-line-text')).toContainText('Draft');
	await expect.poll(() => actions.evaluate(element => {
		const mic = element.querySelector('.ash-chat-input-mic-action')!;
		const send = element.querySelector('.ash-chat-input-send-action')!;
		const micBounds = mic.getBoundingClientRect();
		const sendBounds = send.getBoundingClientRect();
		const radius = parseFloat(getComputedStyle(send).borderTopLeftRadius);
		return micBounds.width === sendBounds.width && sendBounds.width === sendBounds.height
			&& micBounds.top === sendBounds.top && micBounds.right <= sendBounds.left
			&& radius > 0 && radius < sendBounds.width / 2;
	})).toBe(true);
});

for (const locale of ['en', 'zh-CN']) {
	test(`new Session host chooser preserves keyboard selection and scope in ${locale}`, async ({ page }) => {
		await page.setViewportSize({ width: 1179, height: 770 });
		await page.goto(`/sessions.html?multiHost&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control')
			.getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const active = page.locator('.ash-sessions-chat-slot.active');
		const draftPane = active.locator('[data-untitled-session-id]');
		const draftId = await draftPane.getAttribute('data-untitled-session-id');
		const picker = active.getByRole('button', {
			name: locale === 'en' ? /^Run on:/ : /^运行位置：/,
		});
		await picker.hover();
		await expect(page.getByRole('tooltip')).toHaveText((await picker.getAttribute('aria-label'))!);
		const pickerLabels = active.locator(
			':is(.ash-sessions-environment-picker, .ash-sessions-workspace-picker) .ash-icon-label-text',
		);
		await expect.poll(() => pickerLabels.evaluateAll(labels => labels.map(label =>
			label.clientWidth > 0 && label.scrollWidth === label.clientWidth,
		))).toEqual([true, true]);
		const footer = active.locator('.ash-sessions-chat-input-footer');
		await expect(footer.locator('.ash-chat-input-agent-action')).toHaveCount(0);
		const controls = footer.locator(
			'.ash-sessions-environment-picker, .ash-sessions-workspace-picker',
		);
		await expect(controls).toHaveCount(2);
		await expect(active.locator('[data-action-id="ash.chat.input.attach"] button')).toHaveAccessibleDescription(locale === 'en' ? 'Permissions: Manual' : '权限：手动');
		for (const control of await controls.all()) {
			await expect(control).toHaveCSS('padding-inline-start', '8px');
			await expect(control).toHaveCSS('padding-inline-end', '8px');
		}
		const meter = footer.locator('.ash-chat-context-usage-button');
		await expect(meter).toBeHidden();
		await expect.poll(() => controls.evaluateAll(buttons => {
			const [environment, project] = buttons.map(button => button.getBoundingClientRect());
			return environment.width > 0 && project.width > 0 && project.left >= environment.right;
		})).toBe(true);
		await expect(picker.locator('[data-ash-icon-id="local"]')).toBeVisible();
		const input = active.locator('.ash-chat-input-editor').getByRole('textbox');
		await input.press('Alt+F1');
		const help = page.locator('.ash-accessible-view-content');
		await expect(help).toHaveValue(locale === 'en' ? /Use Chat: Open Model Picker or Chat: Open Permission Picker/ : /在命令面板中打开模型或权限选择器/);
		await expect(help).not.toHaveValue(/Open Agent Picker|打开智能体选择器|附件、Agent/);
		await page.keyboard.press('Escape');
		await expect(input).toBeFocused();
		await page.keyboard.type('Draft survives changing host');
		await picker.focus();
		await picker.press('ArrowDown');
		const menu = page.locator('.ash-sessions-environment-menu');
		await expect(menu.getByRole('menuitemradio', { name: locale === 'en' ? 'This Computer' : '此电脑', exact: true }))
			.toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect(picker).toBeFocused();
		await picker.press('Enter');
		await menu.getByRole('menuitemradio', { name: 'Host B', exact: true }).click();
		await expect
			.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.activeProvider()))
			.toBe('Host B');
		await expect(picker.locator('[data-ash-icon-id="remote"]')).toBeVisible();
		await expect(draftPane).toHaveAttribute('data-untitled-session-id', draftId!);
		await expect(active.locator('.stanza-editor-line-text')).toContainText('Draft survives changing host');
		await expect(meter).toBeHidden();
		await active.locator('.ash-chat-input-model-action').click();
		const modelPicker = page.getByRole('dialog').filter({ has: page.getByRole('menuitemradio', { name: 'Host B model', exact: true }) });
		await expect(modelPicker.getByRole('menuitemradio')).toHaveCount(1);
		await modelPicker.getByRole('menuitemradio', { name: 'Host B model', exact: true }).click();
		await expect(page.locator('.ash-sessions-chat-slot.active')).toContainText('Host B model');
		await picker.press('ArrowDown');
		await expect(menu.getByRole('menuitemradio', { name: 'Host B', exact: true })).toBeChecked();
		await page.keyboard.press('Escape');
		await expect(picker).toBeFocused();
	});
}

for (const locale of ['en', 'zh-CN']) {
	test(`Chat and Code row menus close on a second click with frosted glass (${locale})`, async ({ page }) => {
		const chinese = locale === 'zh-CN';
		const list = page.locator('.ash-sessions-list:visible');
		const menu = page.getByRole('menu');
		const checkToggle = async (row: Locator, more: Locator) => {
			await more.hover();
			const hover = await row.evaluate(element => getComputedStyle(element).backgroundColor);
			await more.click();
			await expect(menu).toBeVisible();
			await expect(more).toHaveAttribute('aria-expanded', 'true');
			// Sample at dismissal so a transient loss of the row highlight cannot go unnoticed.
			const onDismiss = await more.evaluateHandle(button => {
				const state = { background: '' };
				const observer = new MutationObserver(() => {
					observer.disconnect();
					state.background = getComputedStyle(button.closest('[role="treeitem"]')!).backgroundColor;
				});
				observer.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] });
				return state;
			});
			// The same button must receive the second click without losing hover.
			expect(await more.evaluate(button => button.matches(':hover'))).toBe(true);
			await page.mouse.down();
			await page.mouse.up();
			await expect(menu).toHaveCount(0);
			await expect(more).toHaveAttribute('aria-expanded', 'false');
			expect(await onDismiss.evaluate(state => state.background)).toBe(hover);
			await onDismiss.dispose();
			await expect(row).toHaveCSS('background-color', hover);
			await more.click();
			await expect(menu).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(menu).toHaveCount(0);
			await expect(more).toBeFocused();
		};
		for (const mode of ['chat', 'code']) {
			await page.goto(`/sessions.html?multiHost&sessionMode=${mode}&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			// The desktop frosted glass contribution is absent in the browser fixture.
			await page.addStyleTag({ content: '.ash-context-view-menu { backdrop-filter: blur(14px); }' });
			if (mode === 'code') {
				await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			}
			const project = list.getByRole('treeitem', { name: /^Search project fixture/ });
			const more = project.getByRole('button', { name: chinese ? '更多项目操作' : 'More project actions', exact: true });
			await project.hover();
			await checkToggle(project, more);
			const conversation = list.getByRole('treeitem', { name: 'Task from Host B', exact: true });
			await conversation.hover();
			await checkToggle(conversation, conversation.getByRole('button', { name: chinese ? '更多操作' : 'More actions', exact: true }));
		}
	});

	test(`Code sidebar highlights the project while its menu is open (${locale})`, async ({ page }) => {
		await page.goto(`/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list:visible');
		const project = list.getByRole('button', { name: 'Search project fixture', exact: true });
		const projectRow = list.getByRole('treeitem', { name: 'Search project fixture', exact: true });
		const more = projectRow.getByRole('button', { name: chinese ? '更多项目操作' : 'More project actions', exact: true });
		const conversationRow = list.getByRole('treeitem', { name: 'Task from Host A', exact: true, level: 3 });
		const conversation = conversationRow.getByRole('button', { name: 'Task from Host A', exact: true });
		const conversationMore = conversationRow.getByRole('button', { name: chinese ? '更多操作' : 'More actions', exact: true });
		const unpin = page.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true });
		const pin = page.getByRole('menuitem', { name: chinese ? '置顶' : 'Pin', exact: true });
		const transparent = 'rgba(0, 0, 0, 0)';

		await conversation.click();
		await expect(conversationRow).toHaveAttribute('aria-selected', 'true');
		await expect(projectRow).toHaveCSS('background-color', transparent);
		const selectionBackground = await conversationRow.evaluate(row => getComputedStyle(row).backgroundColor);
		expect(selectionBackground).not.toBe(transparent);
		await project.hover();
		const hoverBackground = await projectRow.evaluate(row => getComputedStyle(row).backgroundColor);
		expect(hoverBackground).not.toBe(transparent);
		expect(hoverBackground).not.toBe(selectionBackground);
		await project.click({ button: 'right' });
		await unpin.hover();
		expect(await projectRow.evaluate(row => row.matches(':hover'))).toBe(false);
		await expect(projectRow).toHaveCSS('background-color', hoverBackground);
		await expect(projectRow).toHaveAttribute('aria-selected', 'false');
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(more).toHaveCSS('background-color', transparent);
		await expect(conversationRow).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('Escape');
		await expect(unpin).toHaveCount(0);
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(projectRow).toHaveCSS('background-color', transparent);

		await project.hover();
		await more.hover();
		const buttonHover = await more.evaluate(button => getComputedStyle(button).backgroundColor);
		expect(buttonHover).not.toBe(transparent);
		await more.click();
		await unpin.hover();
		await expect(projectRow).toHaveCSS('background-color', hoverBackground);
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(more).toHaveCSS('background-color', buttonHover);
		await page.mouse.click(640, 200);
		await expect(unpin).toHaveCount(0);
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(projectRow).toHaveCSS('background-color', transparent);

		await conversation.click({ button: 'right' });
		await pin.hover();
		await expect(conversationRow).toHaveCSS('background-color', selectionBackground);
		await expect(conversationMore).toHaveAttribute('aria-expanded', 'false');
		await expect(conversationMore).toHaveCSS('background-color', transparent);
		await page.keyboard.press('Escape');
		await expect(pin).toHaveCount(0);
		await conversation.hover();
		await conversationMore.press('Shift+F10');
		await expect(pin).toBeVisible();
		await expect(conversationMore).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(conversationMore).toBeFocused();
		await expect(conversationMore).toHaveAttribute('aria-expanded', 'false');

		for (const theme of ['ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await project.hover();
			const themedHover = await projectRow.evaluate(row => getComputedStyle(row).backgroundColor);
			expect(themedHover).not.toBe(transparent);
			await page.mouse.move(0, 0);
			await project.press('Shift+F10');
			await expect(unpin).toBeVisible();
			await expect(projectRow).toHaveCSS('background-color', themedHover);
			await expect(more).toHaveAttribute('aria-expanded', 'false');
			await expect(more).toHaveCSS('background-color', transparent);
			if (theme.includes('high-contrast')) {
				const outline = await projectRow.evaluate(row => getComputedStyle(row, '::after').outlineColor);
				expect(outline).not.toBe(transparent);
			}
			await page.keyboard.press('Escape');
			await expect(project).toBeFocused();
			await expect(projectRow).toHaveCSS('background-color', transparent);
		}
	});
}

test('Sidebar grouping and sorting apply to unpinned project conversations and stay independent by mode', async ({ page }, testInfo) => {
	const list = page.locator('.ash-sessions-list:visible');
	const menu = list.getByRole('button', { name: 'Group and sort', exact: true });
	const project = list.locator('[data-project-id="search-project"]');
	const session = list.getByRole('button', { name: 'Task from Host A. Needs input', exact: true });
	const choose = async (label: string, value: string, screenshot?: string) => {
		await menu.press('Enter');
		await page.getByRole('menuitem', { name: label, exact: true }).press('ArrowRight');
		const option = page.getByRole('menuitemradio', { name: value, exact: true });
		await expect(option).toBeVisible();
		if (screenshot) await page.screenshot({ path: testInfo.outputPath(screenshot) });
		await option.press('Enter');
		await expect(menu).toBeFocused();
	};
	for (const mode of ['chat', 'code']) {
		await page.goto(`/sessions.html?multiHost&sessionMode=${mode}&sidebarGroups&projectPicker&projectNeedsInput&locale=en`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(project).toHaveCount(0);
		await expect(session).toHaveCount(1);
		await session.click();
		await choose('Group by Projects & groups', 'Status', mode + '-group-by.png');
		await expect(project).toHaveCount(0);
		await expect(list.locator('[data-section="recent"]')).toHaveCount(0);
		await expect(list.locator('[data-section^="grouping:status:"]')).toHaveCount(2);
		await expect(list.locator('[data-parent-section="grouping:status:needsInput"]')).toContainText('Task from Host A');
		await expect(session).toHaveCount(1);
		await choose('Sort by Last activity', 'Name', mode + '-sort-by.png');
		await choose('Group by Status', 'None');
		await expect(list.locator('[data-parent-section="recent"][data-row-order-id] .ash-sessions-list-item')).toHaveText(['Task from Host A', 'Task from Host B']);
		await choose('Sort by Name', 'Descending');
		await expect(list.locator('[data-parent-section="recent"][data-row-order-id] .ash-sessions-list-item')).toHaveText(['Task from Host B', 'Task from Host A']);
	}
	await choose('Group by None', 'Projects & groups');
	await expect(project).toHaveCount(0);
	await expect(list.locator('[data-parent-section="recent"]').filter({ hasText: 'Task from Host A' })).toBeVisible();
	await expect(session).toHaveCount(1);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await menu.press('Enter');
	await expect(page.getByRole('menuitem', { name: 'Group by None', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
});

for (const locale of ['en', 'zh-CN'])
	test(`Sidebar groups retain pins and separate Chat and Code expansion (${locale})`, async ({ page }, testInfo) => {
		await page.goto(`/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		const list = page.locator('.ash-sessions-list:visible');
		const mode = page.locator('.ash-window-mode-control');
		const chatMode = mode.getByRole('button', { name: 'Ash', exact: true });
		const codeMode = mode.getByRole('button', { name: 'Code', exact: true });
		const groups = list.getByRole('treeitem', { level: 1 }).getByRole('heading', { level: 3 }).getByRole('button');
		const recent = list.locator('[data-section=recent] > h3 button');
		const pinned = list.locator('[data-section=pinned]');
		const pinnedRows = list.locator('[data-parent-section=pinned]');
		const projects = list.locator('[data-project-id="search-project"]');
		const chatProject = projects.getByRole('button', { name: 'Search project fixture', exact: true });
		const labels = [chinese ? '置顶' : 'Pinned', chinese ? '未分组' : 'Ungrouped'];
		await expect(list.locator('input')).toHaveCount(0);
		await expect(groups).toHaveText(labels);
		await expect(pinned).toBeVisible();
		await expect(list.locator('[data-section=projects]')).toHaveCount(0);
		await expect(chatProject).toBeVisible();
		const taskB = list.getByRole('button', { name: 'Task from Host B', exact: true });
		const pinnedB = pinnedRows.getByRole('button', { name: 'Task from Host B', exact: true });
		await expect(taskB).toHaveCount(0);
		for (const heading of await groups.all()) {
			expect(
				await heading.evaluate(element => {
					const label = element.querySelector('.ash-sessions-list-section-label')!.getBoundingClientRect();
					const chevron = element.querySelector('.ash-sessions-list-section-chevron')!.getBoundingClientRect();
					return chevron.left >= label.right && chevron.left - label.right <= 10;
				}),
			).toBe(true);
		}

		await recent.focus();
		await recent.press('ArrowLeft');
		await expect(recent).toHaveAttribute('aria-expanded', 'false');
		await expect(recent.locator('[data-ash-icon-id=chevron-right-compact]')).toBeVisible();
		await recent.press('ArrowDown');
		await expect(recent).toBeFocused();
		await codeMode.click();
		await expect(groups).toHaveText(labels);
		await expect(recent).toHaveAttribute('aria-expanded', 'true');
		await taskB.focus();
		await taskB.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '置顶' : 'Pin', exact: true }).click();
		await expect(pinnedB).toBeVisible();
		await expect(taskB).toHaveCount(1);
		await expect(groups).toHaveText(labels);
		await expect(page.locator('[data-part="sidebar"]').getByRole('button', { name: chinese ? '分组和排序' : 'Group and sort', exact: true })).toBeVisible();
		const projectToggle = projects.locator(':scope > h3 button');
		const projectChevron = projectToggle.locator('.ash-sessions-list-section-chevron');
		await expect(projectChevron).toBeHidden();
		await projectToggle.hover();
		await expect(projectChevron.locator('.ash-icon:visible')).toHaveCSS('font-size', '16px');
		await page.mouse.move(0, 0);
		const codeProject = list.getByRole('button', { name: 'Search project fixture', exact: true });
		const projectRows = list.locator('[data-parent-project-id=search-project]');
		const taskRow = projectRows.filter({ hasText: 'Task from Host A' });
		const taskA = taskRow.getByRole('button', { name: 'Task from Host A', exact: true });
		const taskStatus = taskRow.locator('.ash-sessions-list-status');
		await expect(taskA).toBeVisible();
		await expect(codeProject).toBeVisible();
		await projectToggle.focus();
		await projectToggle.press('ArrowLeft');
		await expect(projectChevron).toHaveCSS('visibility', 'visible');
		await expect(projectToggle).toHaveAttribute('aria-expanded', 'false');
		await expect(codeProject).toBeVisible();
		await expect(taskA).toBeHidden();
		await expect(list.getByRole('button', { name: 'Task from Host A', exact: true })).toHaveCount(0);
		await expect(pinnedB).toBeVisible();
		await projectToggle.press('ArrowRight');
		await expect(codeProject).toBeVisible();
		await expect(taskA).toBeVisible();
		await expect(taskStatus).toHaveAttribute('data-session-state', 'idle');
		await taskA.click();
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.ashSessionsIntegration.multiHost!.calls.some(
						call => call.host === 'Host A' && call.method === 'subscribe',
					),
				),
			)
			.toBe(true);
		const recentA = list.locator('[data-parent-section="recent"]').getByRole('button', { name: 'Task from Host A', exact: true });
		const selected = list.locator('.ash-sessions-list-item[aria-current="page"]');
		await expect(taskA).toHaveAttribute('aria-current', 'page');
		await expect(selected).toHaveCount(1);
		await expect(recentA).toHaveCount(0);
		await codeProject.focus();
		await codeProject.press('ArrowLeft');
		await expect(selected).toHaveCount(0);
		await expect(codeProject).toBeFocused();
		await codeProject.press('ArrowRight');
		await expect(taskA).toHaveAttribute('aria-current', 'page');
		await taskA.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '置顶' : 'Pin', exact: true }).click();
		const pinnedA = pinnedRows.getByRole('button', { name: 'Task from Host A', exact: true });
		await expect(pinnedA).toBeVisible();
		await expect(recentA).toHaveCount(0);
		await expect(taskA).toHaveCount(0);
		await pinnedA.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true }).click();
		await expect(taskA).toBeVisible();
		await expect(recentA).toHaveCount(0);
		await expect(pinnedA).toHaveCount(0);
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await projectToggle.focus();
			await projectToggle.press('ArrowLeft');
			await expect(projectToggle).toHaveAttribute('aria-expanded', 'false');
			await projectToggle.press('ArrowRight');
			await expect(projectToggle).toBeFocused();
			expect(
				await projectToggle.evaluate(element => {
					const style = getComputedStyle(element);
					return (
						style.outlineStyle !== 'none' &&
						parseFloat(style.outlineWidth) > 0 &&
						element.scrollWidth <= element.clientWidth
					);
				}),
			).toBe(true);
			await expect(taskStatus).toHaveAttribute('data-session-state', 'idle');
		}
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.screenshot({ path: testInfo.outputPath(`sidebar-code-groups-${locale}.png`) });
		await projectToggle.click();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(projectToggle).toHaveAttribute('aria-expanded', 'false');
		await chatMode.click();
		await expect(recent).toHaveAttribute('aria-expanded', 'false');
		await expect(taskB).toHaveCount(0);
		await expect(pinned).toBeVisible();
		await recent.press('ArrowRight');
		await page.screenshot({ path: testInfo.outputPath(`sidebar-chat-groups-${locale}.png`) });
		await codeMode.click();
		await expect(projectToggle).toHaveAttribute('aria-expanded', 'false');
		await expect(pinnedB).toBeVisible();
		await pinnedB.click({ button: 'right' });
		await page.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true }).click();
		await expect(pinnedB).toHaveCount(0);
		await projectToggle.press('ArrowRight');
		await expect(taskA).toBeVisible();
		const recentRows = list.locator('[data-parent-section="recent"]');
		await expect(recentRows.getByRole('button', { name: 'Task from Host B', exact: true })).toBeVisible();
		await chatMode.click();
		await expect(taskA).toHaveCount(0);
		await chatProject.press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: chinese ? '打开项目' : 'Open project', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Search project fixture', exact: true }).click();
		await expect(page.locator('.ash-projects')).toHaveAccessibleName('Search project fixture');
	});

test('Accounts menu focuses the first item only on keyboard open', async ({ page }) => {
	const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
	await expect(accounts.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'account');
	await accounts.click();
	await expect(accounts).toHaveAttribute('aria-expanded', 'true');
	const settings = page.getByRole('menuitem', { name: 'Settings', exact: true });
	const menu = page.getByRole('menu').filter({ has: settings });
	await expect(menu).toBeFocused();
	await expect(menu.locator('.focused')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(accounts).toBeFocused();
	await accounts.press('Enter');
	await expect(settings).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(accounts).toBeFocused();
});

test.describe('Sessions settings components', () => {
	test.beforeEach(async ({ page }) => {
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await expect(accounts.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'account');
		await accounts.click();
		await expect(accounts).toHaveAttribute('aria-expanded', 'true');
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	});

	test('modified settings refresh after configuration changes and reset without replacing search', async ({
		page,
	}) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const search = sessionsSettingsNavigation(settings).getByRole('searchbox', { name: 'Search settings' });
		const setting = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
		const empty = settings.locator('.ash-sessions-settings-empty');
		await search.fill('@id:chat.tips.enabled');
		await expect(setting.getByRole('switch')).toBeChecked();
		await setting.getByRole('switch').focus();
		await setting.getByRole('switch').press('Space');
		await search.fill('@id:chat.tips.enabled @modified');
		await expect(search).toHaveValue('@id:chat.tips.enabled @modified');
		await expect(search).toBeFocused();
		await expect(setting.getByRole('switch')).not.toBeChecked();
		await expect(settings.locator('.ash-sessions-customize')).toHaveCount(0);
		await page.evaluate(() =>
			window.ashSessionsIntegration.updateConfiguration('chat.tips.enabled', undefined),
		);
		await expect(setting).toHaveCount(0);
		await expect(empty).toBeVisible();
		await expect(search).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('chat.tips.enabled', false));
		await expect(setting.getByRole('switch')).not.toBeChecked();
		await expect(empty).toBeHidden();
		await expect(search).toBeFocused();
		const toggle = setting.getByRole('switch');
		await search.press('ArrowDown');
		await expect(toggle).toBeFocused();
		await expect(setting.locator('.ash-switch-track')).toBeInViewport();
		await toggle.press('Shift+F10');
		await settings.getByRole('menuitem', { name: 'Reset Setting', exact: true }).click();
		await expect(setting).toHaveCount(0);
		await expect(empty).toBeVisible();
		await expect(search).toHaveValue('@id:chat.tips.enabled @modified');
		await search.fill('@id:chat.tips.enabled');
		await expect(setting.getByRole('switch')).toBeChecked();
		await expect(empty).toBeHidden();
	});

	test('preferences keyboard navigation works in a narrow window and Accounts opens Agent Window shortcuts', async ({
		page,
	}, testInfo) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const search = sessionsSettingsNavigation(settings).getByRole('searchbox');
		await search.fill('compact');
		await search.press('Escape');
		await expect(search).toHaveValue('');
		await expect(search).toBeFocused();
		await expect(settings).toBeVisible();
		const viewport = page.viewportSize()!;
		await page.setViewportSize({ width: 540, height: 500 });
		await expect(settings.getByRole('heading', { name: 'Profile', exact: true, level: 1 })).toBeVisible();
		await expect(sessionsSettingsCloseButton(settings)).toBeVisible();
		await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
		const desktopApp = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true });
		const profile = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Profile', exact: true });
		await expect(profile).toHaveAttribute('aria-current', 'page');
		await profile.press('End');
		await expect(desktopApp).toBeFocused();
		await expect(desktopApp).toBeInViewport();
		await desktopApp.press('ArrowUp');
		const archived = sessionsSettingsNavigation(settings).locator('[data-settings-category-id="archived-chats"]');
		await expect(archived).toBeFocused();
		await expect(archived).toBeInViewport();
		await expect(archived).toHaveAttribute('aria-current', 'page');
		await archived.press('ArrowDown');
		await expect(desktopApp).toBeFocused();
		await expect(desktopApp).toHaveAttribute('aria-current', 'page');
		await desktopApp.press('ArrowDown');
		await expect(profile).toBeFocused();
		await page.keyboard.press('ArrowDown');
		const appearance = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true });
		await expect(appearance).toBeFocused();
		await expect(appearance).toBeInViewport();
		await expect(appearance).toHaveAttribute('aria-current', 'page');
		await page.setViewportSize(viewport);
		await search.fill('keyboard shortcuts');
		await expect(settings.getByRole('button', { name: 'Manage keyboard shortcuts', exact: true })).toBeVisible();
		await expect(settings.getByRole('button', { name: /Edit shortcut for Global Search/ })).toBeVisible();
		await search.press('Escape');
		await search.press('Escape');
		await expect(settings).toHaveCount(0);
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Shortcuts', exact: true }).click();
		const shortcuts = page.getByRole('dialog', { name: 'Agent Window Keyboard Shortcuts', exact: true });
		await expect(shortcuts).toBeVisible();
		const chat = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true });
		await expect(chat).toHaveAttribute('aria-current', 'page');
		await expect(shortcuts.getByRole('searchbox')).toBeFocused();
		await shortcuts.getByRole('searchbox').fill('Global Search');
		const shortcut = shortcuts.getByRole('listitem').filter({ hasText: 'Global Search' });
		await expect(shortcut).toBeVisible();
		await expect(shortcut.locator('kbd')).toHaveCount(3);
		for (const cap of await shortcut.locator('kbd').all()) {
			await expect(cap).toHaveCSS('height', '20px');
			await expect(cap).toHaveCSS('border-radius', '4px');
		}
		await shortcuts.screenshot({ path: testInfo.outputPath('settings-keycaps.png') });
		await shortcuts.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(shortcuts).toBeHidden();
		await expect(accounts).toBeFocused();
		await expect(chat).toHaveAttribute('aria-current', 'page');
	});

	test('Web settings omit the empty browser category and retain preferences across navigation', async ({ page }) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
		const tips = settings.getByRole('switch', { name: 'Tips', exact: true });
		await expect(tips).toBeChecked();
		await expect(navigation.locator('[data-settings-category-id="browser"]')).toHaveCount(0);
		await tips.press('Space');
		await expect(tips).not.toBeChecked();
		await navigation.locator('[data-settings-category-id="appearance"]').click();
		await navigation.locator('[data-settings-category-id="general"]').click();
		await expect(tips).not.toBeChecked();
		await tips.press('Space');
		await expect(tips).toBeChecked();
	});

	test('Code groups Grep, LSP and layout in the Agent Window alongside Environment settings', async ({ page }) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		await expect(navigation.locator('[data-settings-category-id="tab"]')).toHaveCount(0);
		await expect(navigation.locator('[data-settings-category-id="code-intelligence"]')).toHaveCount(0);
		await navigation.getByRole('group', { name: 'Tools', exact: true }).getByRole('button', { name: 'Code', exact: true }).click();
		const code = settings.getByRole('region', { name: 'Code', exact: true });
		await expect(code.getByRole('switch', { name: 'Index repositories for instant Grep', exact: true })).toBeVisible();
		await expect(code.getByRole('switch', { name: 'Enable LSPs', exact: true })).toBeVisible();
		await expect(code.getByRole('switch', { name: 'Enable LSPs for Worktrees', exact: true })).toBeVisible();
		await expect(code.locator('[data-settings-item-id="sessions.showSessionActivityBar"]')).toBeVisible();

		await navigation.locator('[data-settings-category-id="environment"]').click();
		const environment = settings.getByRole('region', { name: 'Environment', exact: true });
		await expect(environment.getByRole('combobox', { name: 'Default approval mode', exact: true })).toBeVisible();
		await expect(page.locator('.ash-settings-editor')).toHaveCount(0);
	});

	test('Language settings open the Workbench editor', async ({
		page,
	}, testInfo) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@lang:plaintext @id:editor.fontSize');
		await expect(settings).toHaveCount(0);
		const sharedSettings = page.locator('.ash-settings-editor');
		await expect(sharedSettings).toBeVisible();
		await expect(sharedSettings.getByRole('searchbox')).toBeFocused();
		await expect(sharedSettings.locator('[data-settings-item-id="editor.fontSize"]')).toBeVisible();
		const chat = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true });
		await expect(chat).toHaveAttribute('aria-current', 'page');
		await testInfo.attach('shared-settings-preserves-chat', {
			body: await page.screenshot(),
			contentType: 'image/png',
		});
		const closeSharedSettings = page.getByRole('toolbar', { name: 'Close Ash Settings', exact: true }).getByRole('button', { name: 'Close', exact: true });
		const search = sharedSettings.getByRole('searchbox');
		for (const id of ['ashCloud.serverUrl', 'ashCloud.privateChat']) {
			await search.fill(`@id:${id}`);
			await expect(sharedSettings.locator(`[data-settings-item-id="${id}"]`)).toBeVisible();
		}
		await closeSharedSettings.click();
		await expect(chat).toHaveAttribute('aria-current', 'page');
	});

	for (const mode of ['Chat', 'Code']) {
		test(`preferences JSON actions reveal ordinary editors in ${mode}`, async ({ page }) => {
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const modeButton = page.locator('.ash-window-mode-control').getByRole('button', { name: mode === 'Chat' ? 'Ash' : 'Code', exact: true });
			if (mode === 'Code') {
				await sessionsSettingsCloseButton(settings).click();
				await modeButton.click();
				await page.keyboard.press('ControlOrMeta+,');
			}
			await expect(modeButton).toHaveAttribute('aria-pressed', 'true');
			await expect(settings).toBeVisible();
			await new QuickAccess(page).runCommand('workbench.action.openSettingsJson');
			await expect(settings).toHaveCount(0);
			for (const [title, contents] of [
				['User Settings (JSON)', '{}'],
				['Keyboard Shortcuts (JSON)', '[]'],
			] as const) {
				if (title === 'Keyboard Shortcuts (JSON)') {
					await new QuickAccess(page).runCommand('workbench.action.openGlobalKeybindingsFile');
				}
				await expect(page.getByRole('tab', { name: title, exact: true })).toBeVisible();
				const editor = new Editor(page.getByRole('tabpanel', { name: title, exact: true }));
				await editor.waitForEditorContents(source => source.replace(/\s/gu, '') === contents);
				await expect(modeButton).toHaveAttribute('aria-pressed', 'true');
			}
		});
	}

	test('dictation settings switch between local models and API connections', async ({ page }) => {
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
		await navigation.getByRole('button', { name: 'Voice', exact: true }).click();
		await expect(settings.locator('[data-configuration-key="dictation.backend"]')).toBeVisible();
		await expect(settings.getByRole('group', { name: 'Local dictation models' })).toBeVisible();
		await expect(settings.locator('[data-configuration-key="dictation.cloudProvider"]')).toHaveCount(0);
		const dictationBackend = settings.locator('[data-configuration-key="dictation.backend"]').getByRole('combobox');
		const originalDictationBackend = (await dictationBackend.textContent())!.trim();
		const changedDictationBackend = originalDictationBackend === 'Local' ? 'Cloud' : 'Local';
		await dictationBackend.click();
		await page.getByRole('option', { name: changedDictationBackend }).click();
		await expect(dictationBackend).toHaveText(changedDictationBackend);
		await expect(settings.locator('[data-configuration-key="dictation.cloudProvider"]')).toBeVisible();
		await expect(settings.getByRole('group', { name: 'Local dictation models' })).toHaveCount(0);
		await settings.getByRole('button', { name: 'Manage API connections' }).click();
		await expect(settings.getByRole('heading', { name: 'Model list', exact: true })).toBeVisible();
		await navigation.getByRole('button', { name: 'Voice', exact: true }).click();
		await dictationBackend.click();
		await page.getByRole('option', { name: originalDictationBackend }).click();
	});
});

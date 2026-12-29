import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from './sessionsBrowserTest.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../test/automation/sessionsSettings.js';
import { QuickAccess } from '../../../../../test/automation/quickaccess.js';

suite('Session activity bar', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('the session activity bar toggle survives switching workspaces during the settings read', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&locale=en');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const bar = page.getByRole('toolbar', { name: 'Session Activity Bar', exact: true });
		await expect(bar).toBeHidden();
		const settings = await page.evaluateHandle(() => window.ashSessionsIntegration.multiHost!.pauseNextUserSettingsRead());
		try {
			await new QuickAccess(page).runCommand('ash.sessions.toggleSessionActivityBar');
			await expect.poll(() => settings.evaluate(read => read.paused)).toBe(true);
			await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		} finally {
			await settings.evaluate(read => read.resume());
			await settings.dispose();
		}
		await expect(bar).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(bar).toBeVisible();
		await expect(page.locator('.ash-notification-error')).toHaveCount(0);
	});

	test('the floating session activity bar follows the pointer without capture and stays near the bottom on resize', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		const grip = page.locator('.ash-session-activity-grip');
		const strip = page.locator('.ash-session-activity-strip');
		const host = page.locator('.ash-sessions-chat-view');
		await expect(grip).toBeVisible();
		await expect(grip).toHaveCSS('cursor', 'grab');
		const top = () => strip.evaluate(element => element.getBoundingClientRect().top);
		const clearance = async () => await host.evaluate(element => element.getBoundingClientRect().bottom)
			- await strip.evaluate(element => element.getBoundingClientRect().bottom);
		await expect.poll(async () => await top() - await host.evaluate(element => element.getBoundingClientRect().top)).toBe(4);
		const start = await top();
		// A host can decline pointer capture even when the pointer is still down.
		await grip.evaluate(element => { element.setPointerCapture = () => { }; });
		await grip.hover();
		await page.mouse.down();
		await page.mouse.move(600, 715, { steps: 8 });
		await page.mouse.up();
		await expect.poll(top).toBeGreaterThan(start + 100);
		await expect.poll(clearance).toBe(30);
		const notifications = page.locator('.ash-feedback-host');
		await expect.poll(async () => await notifications.evaluate(element => element.getBoundingClientRect().right)
			- await strip.evaluate(element => element.getBoundingClientRect().left)).toBeLessThanOrEqual(-12);
		await page.setViewportSize({ width: 1280, height: 900 });
		await expect.poll(clearance).toBe(30);
		await grip.dblclick();
		await expect.poll(top).toBe(start);
	});

	test('right-aligned notifications follow the visible session activity strip width', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const strip = page.locator('.ash-session-activity-strip');
		const feedback = page.locator('.ash-feedback-host');
		const center = page.locator('.ash-notifications-center');
		await new QuickAccess(page).runCommand('notifications.showList');
		await expect(center).toBeVisible();
		await expect(strip).toBeHidden();
		await expect(feedback).toHaveCSS('right', '12px');
		await expect(center).toHaveCSS('right', '12px');

		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		await expect(strip).toBeVisible();
		await expect(feedback).toHaveCSS('right', '46px');
		// A wider toolbar must reserve its own width, including both inline margins.
		await strip.evaluate(element => { element.style.width = '40px'; });
		await expect(feedback).toHaveCSS('right', '56px');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.sessionActivityBar.fixedColumn', true));
		await expect(page.locator('.ash-session-activity-column .ash-session-activity-strip')).toBeVisible();
		await page.setViewportSize({ width: 400, height: 600 });
		await expect(center).toHaveCSS('right', '56px');
		await expect(center).toHaveCSS('left', '12px');

		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', false));
		await expect(feedback).toHaveCSS('right', '12px');
		await expect(center).toHaveCSS('right', '12px');
	});

	test('the session activity bar settings on the Code page sync with the position menu before sending a message', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const bar = page.getByRole('toolbar', { name: 'Session Activity Bar', exact: true });
		await expect(bar).toBeHidden();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
		const row = settings.locator('[data-settings-item-id="sessions.showSessionActivityBar"]');
		await expect(row).toHaveCount(0);
		await navigation.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(settings.getByRole('heading', { name: 'Code', level: 1, exact: true })).toBeVisible();
		await row.locator('.ash-switch-track').click();
		await expect(row.getByRole('switch')).toBeChecked();
		const positions = settings.locator('[data-settings-item-id="sessions.sessionActivityBar.fixedColumn"]');
		const dock = positions.getByRole('button', { name: 'Docked', exact: true });
		const float = positions.getByRole('button', { name: 'Floating', exact: true });
		await expect(float).toHaveAttribute('aria-pressed', 'true');
		await dock.click();
		await expect(dock).toHaveAttribute('aria-pressed', 'true');
		await sessionsSettingsCloseButton(settings).click();
		await expect(page.locator('.ash-session-activity-column .ash-menu-activity-bar')).toBeVisible();
		const position = page.getByRole('menuitem', { name: 'Position', exact: true });
		const docked = page.getByRole('menuitemcheckbox', { name: 'Docked', exact: true });
		const floating = page.getByRole('menuitemcheckbox', { name: 'Floating', exact: true });
		const files = bar.locator('[data-action-id="ash.sessions.toggleFiles"] button');
		await files.press('Shift+F10');
		await position.press('ArrowRight');
		await expect(docked).toBeChecked();
		await floating.click();
		await expect(bar).toBeVisible();
		await expect(files).toBeVisible();
		await bar.locator('[data-action-id="ash.sessions.toggleChanges"] button').click();
		await expect(page.locator('[data-part="editor"]')).toBeVisible();
		await expect(bar).toBeVisible();
		const grip = page.locator('.ash-session-activity-grip');
		const start = await grip.evaluate(element => element.getBoundingClientRect().top);
		await grip.hover();
		await page.mouse.down();
		await page.mouse.move(600, start + 95);
		await page.mouse.up();
		await expect.poll(() => grip.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(start + 50);
		await grip.dblclick();
		await expect.poll(() => grip.evaluate(element => element.getBoundingClientRect().top)).toBe(start);
		await grip.click({ button: 'right' });
		await position.press('ArrowRight');
		await expect(floating).toBeChecked();
		await docked.click();
		await expect(grip).toBeHidden();
		await page.setViewportSize({ width: 1440, height: 900 });
		const column = page.locator('.ash-session-activity-column');
		await expect.poll(() => column.evaluate(element => element.getBoundingClientRect().right)).toBe(1440);
		await expect(column).toHaveCSS('width', '34px');
		const editor = page.locator('[data-part="editor"]');
		await expect.poll(async () => await editor.evaluate(element => element.getBoundingClientRect().right)
			- await column.evaluate(element => element.getBoundingClientRect().left)).toBeLessThanOrEqual(0);
		await files.click();
		await expect(files).toHaveAttribute('aria-pressed', 'true');
		await files.press('Shift+F10');
		await position.press('ArrowRight');
		await expect(docked).toBeChecked();
		await floating.click();
		await expect(grip).toBeVisible();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		await navigation.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(float).toHaveAttribute('aria-pressed', 'true');
	});

	for (const locale of ['en', 'zh-CN']) test(`the session activity bar moves Code tools beside the conversation in ${locale}`, async () => {
		const { page } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, `multiHost&locale=${locale}`);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();

		const titlebar = page.locator('[data-part="titlebar"]');
		const conversation = page.locator('[data-part="sessions"]');
		const grid = conversation.locator('.ash-sessions-chat-grid');
		const bar = conversation.getByRole('toolbar', { name: chinese ? '会话活动栏' : 'Session Activity Bar', exact: true });
		const filesSelector = '[data-action-id="ash.sessions.toggleFiles"] button';
		const changesSelector = '[data-action-id="ash.sessions.toggleChanges"] button';
		const width = (locator: Locator) => locator.evaluate(element => element.getBoundingClientRect().width);
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(bar).toHaveCount(0);
		const originalWidth = await width(grid);

		await new QuickAccess(page).runCommand('ash.sessions.toggleSessionActivityBar');
		await expect(bar).toBeVisible();
		await expect(bar).toHaveAttribute('aria-orientation', 'vertical');
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(titlebar.locator(changesSelector)).toHaveCount(0);
		await expect.poll(async () => originalWidth - await width(grid)).toBe(34);
		await expect(conversation.locator('.ash-session-activity-strip')).toHaveCSS('width', '30px');
		const files = bar.locator(filesSelector);
		const changes = bar.locator(changesSelector);
		await expect(files).toHaveCSS('width', '24px');
		await changes.focus();
		await changes.press('ArrowDown');
		await expect(files).toBeFocused();
		await files.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /按 Tab 进入会话活动栏/u : /Use Tab to reach the Session Activity Bar/u);
		await page.keyboard.press('Escape');
		await expect(files).toBeFocused();
		await files.press('Enter');
		await expect(page.locator('[data-part="editor"]')).toBeVisible();
		await expect(files).toHaveAttribute('aria-pressed', 'true');
		if (chinese) {
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
			await expect(files).toHaveCSS('border-top-color', 'rgb(255, 255, 255)');
		}
		await files.press('Shift+F10');
		const toggle = page.getByRole('menuitem', { name: chinese ? '切换会话活动栏' : 'Toggle Session Activity Bar', exact: true });
		await expect(toggle).toBeVisible();
		await toggle.press('Escape');
		await expect(files).toBeFocused();
		await files.press('Shift+F10');
		await toggle.click();
		await expect(bar).toHaveCount(0);
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(conversation.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox')).toBeFocused();
	});
});

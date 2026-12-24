import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { expectIconLayout } from '../../../../../test/unit/browser/iconAlignment.js';
import { NotificationsPosition } from '../../../workbench/common/notifications.js';

suite('Sessions notification presentation', () => {
	const browser = useBrowserTests();

	test('the status bar centers the window-sized notification bell', async () => {
		const { page } = browser;
		await page.goto('/sessionsNotifications.html');
		const bell = page.locator('.ash-statusbar-item-label > .ash-icon-bell');
		await expect(bell).toHaveCSS('font-size', '20px');
		await expectIconLayout(bell);
	});

	test('severity icons are filled on toasts and outlined in history', async () => {
		const { page } = browser;
		await page.goto('/sessionsNotifications.html?noStatusbar');
		await page.evaluate(() => {
			window.ashNotificationsIntegration.notifyOptions('Information', 1);
			window.ashNotificationsIntegration.notifyOptions('Warning', 2);
			window.ashNotificationsIntegration.notifyOptions('Error', 3);
		});
		for (const id of ['info', 'warning', 'error']) {
			await expect(page.locator(`.ash-notification .ash-notification-severity-${id} .ash-icon`)).toHaveAttribute('data-ash-icon-id', `${id}-filled`);
		}
		const errorColors = ['rgb(220, 53, 69)', 'rgb(255, 112, 117)', 'rgb(255, 128, 128)', 'rgb(161, 38, 13)'];
		const warningColors = ['rgb(232, 145, 12)', 'rgb(255, 179, 64)', 'rgb(255, 255, 0)', 'rgb(101, 64, 0)'];
		for (const [theme, color] of errorColors.entries()) {
			await page.evaluate(index => window.ashNotificationsIntegration.theme(index), theme);
			await expect(page.locator('.ash-notification .ash-notification-severity-error')).toHaveCSS('color', color);
			await expect(page.locator('.ash-notification .ash-notification-severity-warning')).toHaveCSS('color', warningColors[theme]!);
			await browser.info.attach(`toast-icons-${theme}`, { body: await page.locator('.ash-notification-host').screenshot(), contentType: 'image/png' });
		}
		await page.evaluate(() => window.ashNotificationsIntegration.show());
		for (const id of ['info', 'warning', 'error']) {
			await expect(page.locator(`.ash-notifications-row .ash-notification-severity-${id} .ash-icon`)).toHaveAttribute('data-ash-icon-id', id);
		}
	});

	test('stacked toasts fit their messages and share the configured edge', async () => {
		const { page } = browser;
		await page.goto('/sessionsNotifications.html?noStatusbar&zh');
		await page.evaluate(() => {
			window.ashNotificationsIntegration.notifyOptions('已保存');
			window.ashNotificationsIntegration.notifyOptions('请在模型设置中添加语音服务的 API 密钥。', 3);
		});
		const short = page.locator('.ash-notification').filter({ hasText: '已保存' });
		const error = page.locator('.ash-notification-error');
		await expect(error.locator('.ash-notification-severity .ash-icon')).toHaveAttribute('data-ash-icon-id', 'error-filled');
		await expect(short).toBeVisible();
		for (const position of [NotificationsPosition.BOTTOM_RIGHT, NotificationsPosition.BOTTOM_LEFT]) {
			await page.evaluate(value => window.ashNotificationsIntegration.setPosition(value), position);
			const small = (await short.boundingBox())!;
			const large = (await error.boundingBox())!;
			expect(small.width).toBeLessThan(large.width);
			expect(large.width).toBeLessThan(420);
			if (position === NotificationsPosition.BOTTOM_LEFT) expect(small.x).toBe(12);
			else expect(small.x + small.width).toBe(large.x + large.width);
		}
	});

	test('toasts use the window edge, light elevation and accessible controls in every theme', async () => {
		const { page } = browser;
		await page.goto('/sessionsNotifications.html?noStatusbar&zh');
		await page.evaluate(() => window.ashNotificationsIntegration.notify('通知保留操作和完整内容。'));
		const toast = page.locator('.ash-notification');
		const close = toast.getByRole('button', { name: '移除通知', exact: true });
		await expect(toast).toBeVisible();
		await expect(page.locator('.ash-notifications-toggle')).toHaveCount(0);
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashNotificationsIntegration.theme(index), theme);
			await expect(toast).toHaveCSS('border-radius', '12px');
			await expect(toast).toHaveCSS('font-size', '14px');
			await expect(close).toHaveCSS('width', '28px');
			await expect(close).toHaveCSS('height', '28px');
			const geometry = await toast.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				return { bottom: innerHeight - bounds.bottom, right: innerWidth - bounds.right, shadow: getComputedStyle(element).boxShadow };
			});
			expect(geometry.bottom).toBe(12);
			expect(geometry.right).toBe(12);
			if (theme >= 2) {
				expect(geometry.shadow).toBe('none');
				await expect(toast).toHaveCSS('border-top-color', theme === 2 ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');
			} else {
				expect(geometry.shadow).toContain('0px 2px 8px 0px');
			}
			await toast.getByRole('button', { name: 'Run action', exact: true }).focus();
			await page.keyboard.press('Tab');
			await expect(close).toBeFocused();
			await expect(close).toHaveCSS('outline-style', 'solid');
			await browser.info.attach(`sessions-notification-theme-${theme}`, { body: await page.screenshot(), contentType: 'image/png' });
		}
		await close.click();
		await expect(toast).toHaveCount(0);
		expect(await page.evaluate(() => window.ashNotificationsIntegration.history())).toEqual([]);
	});

	test('position settings, history and narrow layouts retain the Sessions presentation', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 360, height: 480 });
		await page.goto('/sessionsNotifications.html?noStatusbar');
		await page.evaluate(() => window.ashNotificationsIntegration.notify('A long notification with https://example.test/very/long/path/without/spaces and actions.'));
		const toast = page.locator('.ash-notification');
		await expect(toast).toBeVisible();
		for (const position of [NotificationsPosition.BOTTOM_LEFT, NotificationsPosition.TOP_RIGHT, NotificationsPosition.BOTTOM_RIGHT]) {
			await page.evaluate(value => window.ashNotificationsIntegration.setPosition(value), position);
			const geometry = await toast.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				return { left: bounds.left, top: bounds.top, right: innerWidth - bounds.right, bottom: innerHeight - bounds.bottom, fits: element.scrollWidth <= element.clientWidth };
			});
			expect(geometry.fits).toBe(true);
			if (position === 'top-right') expect(geometry.top).toBe(43);
			else expect(geometry.bottom).toBe(12);
			if (position === 'bottom-left') expect(geometry.left).toBe(12);
			else expect(geometry.right).toBe(12);
		}
		await page.evaluate(() => window.ashNotificationsIntegration.show());
		const center = page.locator('.ash-notifications-center');
		await expect(center).toBeVisible();
		await expect(center).toHaveCSS('border-radius', '12px');
		expect(await center.evaluate(element => innerHeight - element.getBoundingClientRect().bottom)).toBe(12);
		await page.keyboard.press('Escape');
		await expect(center).toBeHidden();
	});
});

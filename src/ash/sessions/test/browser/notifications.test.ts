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
		const host = page.locator('.ash-notification-host');
		for (const id of ['info', 'warning', 'error']) {
			await expect(page.locator(`.ash-notification .ash-notification-severity-${id} .ash-icon`)).toHaveAttribute('data-ash-icon-id', `${id}-filled`);
		}
		await host.hover();
		await expect(host).toHaveAttribute('data-stack-expanded', '');
		const errorColors = ['rgb(220, 53, 69)', 'rgb(255, 112, 117)', 'rgb(255, 128, 128)', 'rgb(161, 38, 13)'];
		const warningColors = ['rgb(232, 145, 12)', 'rgb(255, 179, 64)', 'rgb(255, 255, 0)', 'rgb(101, 64, 0)'];
		for (const [theme, color] of errorColors.entries()) {
			await page.evaluate(index => window.ashNotificationsIntegration.theme(index), theme);
			await expect(page.locator('.ash-notification .ash-notification-severity-error')).toHaveCSS('color', color);
			await expect(page.locator('.ash-notification .ash-notification-severity-warning')).toHaveCSS('color', warningColors[theme]!);
			await browser.info.attach(`toast-icons-${theme}`, { body: await host.screenshot(), contentType: 'image/png' });
		}
		await page.evaluate(() => window.ashNotificationsIntegration.show());
		for (const id of ['info', 'warning', 'error']) {
			await expect(page.locator(`.ash-notifications-row .ash-notification-severity-${id} .ash-icon`)).toHaveAttribute('data-ash-icon-id', id);
		}
	});

	test('single toasts hug their messages while stacked toasts share uniform width on the configured edge', async () => {
		const { page } = browser;
		await page.goto('/sessionsNotifications.html?noStatusbar&zh');
		await page.evaluate(() => window.ashNotificationsIntegration.notifyOptions('已保存'));
		const toast = page.locator('.ash-notification');
		await expect(toast).toBeVisible();
		await expect(page.locator('.ash-notification-host')).toHaveCSS('pointer-events', 'none');
		const shortWidth = (await toast.boundingBox())!.width;
		await page.evaluate(() => {
			window.ashNotificationsIntegration.clear();
			window.ashNotificationsIntegration.notifyOptions('请在模型设置中添加语音服务的 API 密钥。', 3);
		});
		await expect(toast.locator('.ash-notification-severity .ash-icon')).toHaveAttribute('data-ash-icon-id', 'error-filled');
		const longWidth = (await toast.boundingBox())!.width;
		expect(shortWidth).toBeLessThan(longWidth);
		expect(longWidth).toBeLessThanOrEqual(360);

		await page.evaluate(() => {
			window.ashNotificationsIntegration.clear();
			window.ashNotificationsIntegration.startProgress();
		});
		await expect(toast).toHaveClass(/ash-notification-has-progress/);
		await expect.poll(async () => Math.round((await toast.boundingBox())!.width)).toBe(360);
		await page.evaluate(() => window.ashNotificationsIntegration.finishProgress());

		await page.evaluate(() => {
			window.ashNotificationsIntegration.notifyOptions('请在模型设置中添加语音服务的 API 密钥。', 3);
			window.ashNotificationsIntegration.notifyOptions('已保存');
		});
		const host = page.locator('.ash-notification-host');
		await expect(host).toHaveAttribute('data-stack-multi', '');
		await host.hover();
		await expect(host).toHaveAttribute('data-stack-expanded', '');
		for (const position of [NotificationsPosition.BOTTOM_RIGHT, NotificationsPosition.BOTTOM_LEFT]) {
			await page.evaluate(value => window.ashNotificationsIntegration.setPosition(value), position);
			await expect.poll(async () => {
				const boxes = await page.locator('.ash-notification').evaluateAll(elements => elements.map(element => {
					const bounds = element.getBoundingClientRect();
					return { x: Math.round(bounds.left), right: Math.round(innerWidth - bounds.right), width: Math.round(bounds.width) };
				}));
				return boxes;
			}).toEqual(position === NotificationsPosition.BOTTOM_LEFT
				? [{ x: 12, right: expect.any(Number), width: 360 }, { x: 12, right: expect.any(Number), width: 360 }]
				: [{ x: expect.any(Number), right: 12, width: 360 }, { x: expect.any(Number), right: 12, width: 360 }]);
		}
	});

	test('consecutive notifications with distinct ids collapse into a stacked deck and expand on hover and focus', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 960, height: 720 });
		await page.goto('/sessionsNotifications.html?noStatusbar&zh');
		await page.mouse.move(10, 10);
		await page.evaluate(() => {
			for (let index = 1; index <= 5; index++) {
				window.ashNotificationsIntegration.notifyWithId(`archive-${index}`, '对话已归档', 1, '撤销');
			}
		});
		const host = page.locator('.ash-notification-host');
		const toasts = page.locator('.ash-notification');
		await expect(toasts).toHaveCount(5);
		await expect(host).toHaveAttribute('data-stack-multi', '');
		await expect(host).not.toHaveAttribute('data-stack-expanded', '');

		// Collapsed deck: front card sits at bottom-right; behind cards peek upward with decreasing scale and hidden content.
		await expect.poll(async () => {
			const cards = await toasts.evaluateAll(elements => elements.map(element => {
				const bounds = element.getBoundingClientRect();
				const message = element.querySelector<HTMLElement>('.ash-notification-message')!;
				return {
					bottom: Math.round(innerHeight - bounds.bottom),
					top: Math.round(bounds.top),
					width: Math.round(bounds.width),
					opacity: Number(getComputedStyle(element).opacity),
					messageOpacity: Number(getComputedStyle(message).opacity),
				};
			}));
			if (cards.length !== 5) return false;
			const [front, second, third, fourth, fifth] = cards;
			return front.bottom === 12
				&& front.width === 360
				&& front.messageOpacity === 1
				&& second.width < front.width
				&& third.width < second.width
				&& fourth.width < third.width
				&& second.top < front.top
				&& third.top < second.top
				&& fourth.top < third.top
				&& second.messageOpacity === 0
				&& fifth.opacity === 0;
		}).toBe(true);
		const collapsedHeight = (await host.boundingBox())!.height;
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashNotificationsIntegration.theme(index), theme);
			await expect(toasts.nth(3)).toHaveCSS('opacity', theme >= 2 ? '1' : '0.72');
			await browser.info.attach(`stacked-collapsed-theme-${theme}`, { body: await page.screenshot(), contentType: 'image/png' });
		}
		await page.evaluate(() => window.ashNotificationsIntegration.theme(0));

		// Hovering expands all 5 cards upward at equal width with 8px gaps and keeps the front card anchored.
		await host.hover();
		await expect(host).toHaveAttribute('data-stack-expanded', '');
		await expect.poll(async () => {
			const cards = await toasts.evaluateAll(elements => elements.map(element => {
				const bounds = element.getBoundingClientRect();
				return {
					top: Math.round(bounds.top),
					bottom: Math.round(bounds.bottom),
					width: Math.round(bounds.width),
					opacity: Number(getComputedStyle(element).opacity),
				};
			}));
			if (cards.length !== 5) return false;
			if (Math.round(720 - cards[0].bottom) !== 12) return false;
			for (let index = 0; index < cards.length; index++) {
				if (cards[index].width !== 360 || cards[index].opacity !== 1) return false;
				if (index > 0 && Math.abs((cards[index - 1].top - cards[index].bottom) - 8) > 1) return false;
			}
			return true;
		}).toBe(true);
		const expandedHeight = (await host.boundingBox())!.height;
		expect(expandedHeight).toBeGreaterThan(collapsedHeight + 150);
		for (let theme = 0; theme < 4; theme++) {
			await page.evaluate(index => window.ashNotificationsIntegration.theme(index), theme);
			await browser.info.attach(`stacked-expanded-theme-${theme}`, { body: await page.screenshot(), contentType: 'image/png' });
		}
		await page.evaluate(() => window.ashNotificationsIntegration.theme(0));

		// Invoking an action removes one card while keeping the rest expanded under the pointer.
		await toasts.first().getByRole('button', { name: '撤销', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashNotificationsIntegration.actionRuns)).toBe(1);
		await expect(toasts).toHaveCount(4);

		// Moving away collapses the stack back to deck mode.
		await page.mouse.move(10, 10);
		await expect(host).not.toHaveAttribute('data-stack-expanded', '');

		// Keyboard focus expands the stack and top-right fans cards downward.
		await page.evaluate(() => window.ashNotificationsIntegration.setPosition(NotificationsPosition.TOP_RIGHT));
		await expect(host).toHaveAttribute('data-stack-direction', 'down');
		await page.mouse.click(10, 10);
		await page.keyboard.press('Tab');
		await expect(toasts.first()).toBeFocused();
		await expect(host).toHaveAttribute('data-stack-expanded', '');
		await expect.poll(async () => {
			const tops = await toasts.evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().top)));
			return tops.length === 4 && tops[0] === 43 && tops[1] > tops[0] && tops[2] > tops[1] && tops[3] > tops[2];
		}).toBe(true);
		await page.keyboard.press('ArrowDown');
		await expect(toasts.nth(1)).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(toasts).toHaveCount(0);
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
			await expect.poll(async () => toast.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				return { bottom: Math.round(innerHeight - bounds.bottom), right: Math.round(innerWidth - bounds.right) };
			})).toEqual({ bottom: 12, right: 12 });
			const shadow = await toast.evaluate(element => getComputedStyle(element).boxShadow);
			if (theme >= 2) {
				expect(shadow).toBe('none');
				await expect(toast).toHaveCSS('border-top-color', theme === 2 ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');
			} else {
				expect(shadow).toContain('0px 2px 8px 0px');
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
			await expect.poll(async () => toast.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				return {
					left: Math.round(bounds.left),
					top: Math.round(bounds.top),
					right: Math.round(innerWidth - bounds.right),
					bottom: Math.round(innerHeight - bounds.bottom),
					fits: element.scrollWidth <= element.clientWidth,
				};
			})).toMatchObject({
				fits: true,
				...(position === 'top-right' ? { top: 43 } : { bottom: 12 }),
				...(position === 'bottom-left' ? { left: 12 } : { right: 12 }),
			});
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

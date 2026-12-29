import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Session resource protection', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Session resource protection only offers inline approval after a stop on the originating host', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&locale=zh-CN&resourceProtection');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const open = (host: string) => sidebar.getByRole('button', { name: 'Task from ' + host, exact: true }).click();
		const menu = page.locator('.ash-sessions-titlebar-more:visible');
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const allow = slot.getByRole('button', { name: '仅本会话允许', exact: true });
		const message = slot.getByText(/约 33 GB.*16 GB/);
		const confirmed = slot.getByText(/本会话的命令可以使用更多内存/);
		await open('Host A');
		await menu.press('Enter');
		await expect(page.getByRole('menu').last()).toBeVisible();
		const popup = page.locator('.ash-context-view').filter({ has: page.getByRole('menu').last() });
		expect(Math.abs((await popup.boundingBox())!.x - (await menu.boundingBox())!.x)).toBeLessThanOrEqual(1);
		await expect(page.getByText('资源保护', { exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(allow).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.stopForMemory('Host A'));
		await expect(message).toBeVisible();
		await expect(page.getByText(/约 33 GB.*16 GB/)).toHaveCount(1);
		await expect(allow).toBeEnabled();
		await open('Host B');
		await expect(message).toBeHidden();
		await expect(allow).toHaveCount(0);
		await open('Host A');
		await allow.press('Enter');
		await expect(confirmed).toBeVisible();
		await expect(message).toHaveCount(0);
		await expect(allow).toHaveCount(0);
		await expect(page.getByText('恢复保护', { exact: true })).toHaveCount(0);
		await open('Host B');
		await expect(confirmed).toBeHidden();
		await open('Host A');
		await expect(confirmed).toBeVisible();
	});

	test('Session resource protection restores a background stop in Chat and never reruns the command', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&sidebarGroups&projectPicker&resourceProtection&locale=en');
		const chat = page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Task from Host B', exact: true });
		await expect(chat).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.stopForMemory('Host B'));
		await expect(page.getByText(/33 GB.*16 GB/)).toHaveCount(0);
		await chat.click();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		await expect(slot.getByText(/33 GB.*16 GB/)).toBeVisible();
		await slot.getByRole('button', { name: 'Allow in this session', exact: true }).click();
		await expect(slot.getByText(/Ask Ash to run the command again/)).toBeVisible();
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'send' || call.method === 'queue'))).toEqual([]);
	});
});

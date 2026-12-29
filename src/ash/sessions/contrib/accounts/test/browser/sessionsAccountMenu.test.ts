import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectMenuSurface, expectAccountMenuAlignment } from '../../../../test/browser/sessionsLayoutAssertions.js';
import { sessionsSettingsNavigation } from '../../../../../../../test/automation/sessionsSettings.js';

suite('Sessions account menu', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('API Keys opens its settings page from Accounts', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog&apiKeys');
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'API Keys', exact: true }).click();
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await expect(settings.getByRole('heading', { name: 'API Keys', level: 1 })).toBeVisible();
		await expect(settings.locator('[data-settings-tree-item-id^="models.subscriptions."]')).toHaveCount(0);
		const add = page.getByRole('button', { name: 'New provider', exact: true });
		await add.click();
		await page.getByRole('menuitem', { name: 'Custom', exact: true }).click();
		const dialog = page.locator('.ash-settings-form-dialog[open]');
		await expect(dialog.getByRole('button', { name: 'Test connection' })).toBeDisabled();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(add).toBeFocused();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Models', exact: true }).click();
		await expect(add).toHaveCount(0);
		await expect(settings.locator('[data-settings-tree-item-id^="models.subscriptions."]')).toHaveCount(0);
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Subscriptions', exact: true }).click();
		await expect(settings.getByRole('heading', { name: 'Subscriptions', level: 1 })).toBeVisible();
	});

	test('account menu logs out only the confirmed subscription account and retries failures', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout');
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const menu = page.locator('.ash-sessions-account-menu');
		const logout = menu.getByRole('menuitem', { name: 'Log out', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		const calls = () => page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts);
		await accounts.click();
		await expectAccountMenuAlignment(menu, accounts);
		await expect(menu.getByRole('separator')).toHaveCount(1);
		await expect(menu.getByRole('menuitem').last()).toHaveText('Log out');
		const help = menu.getByRole('menuitem', { name: 'Help', exact: true });
		const line = (await menu.getByRole('separator').boundingBox())!;
		expect(line.y).toBeGreaterThan((await help.boundingBox())!.y);
		expect(line.y).toBeLessThan((await logout.boundingBox())!.y);
		await expect(logout.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'sign-out');
		await page.screenshot({ path: info.outputPath('subscription-menu.png') });
		await logout.click();
		await expect(dialog.getByRole('checkbox')).toHaveCount(2);
		await expect(submit).toBeDisabled();
		const personal = dialog.getByRole('checkbox', { name: /personal@example\.com/u });
		const work = dialog.getByRole('checkbox', { name: /work@example\.com/u });
		await expect(personal).toBeFocused();
		await page.keyboard.press('Space');
		await expect(personal).toBeChecked();
		await expect(submit).toBeEnabled();
		await page.keyboard.press('Space');
		await expect(submit).toBeDisabled();
		await page.keyboard.press('Tab');
		await expect(work).toBeFocused();
		await page.keyboard.press('Space');
		await expect(work).toBeChecked();
		await expect(dialog.locator('.ash-checkbox-checkmark:visible')).toHaveCount(1);
		await expect(submit).toBeEnabled();
		await page.screenshot({ path: info.outputPath('subscription-logout.png') });
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		expect(await calls()).toEqual([]);
		await accounts.click();
		await logout.click();
		await work.check();
		expect(await calls()).toEqual([]);
		await submit.click();
		await expect(dialog.getByRole('alert')).toContainText('Could not disconnect ChatGPT');
		await expect(work).toBeChecked();
		await submit.click();
		await expect(accounts).toBeFocused();
		expect(await calls()).toEqual(['chatgpt-subscription/work', 'chatgpt-subscription/work']);
		await accounts.click();
		await logout.click();
		await expect(dialog.getByRole('checkbox')).toHaveCount(0);
		await expect(dialog).toContainText('personal@example.com');
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await submit.click();
		await expect(dialog).toBeHidden();
		await accounts.click();
		await expect(menu).toBeVisible();
		await expect(logout).toHaveCount(0);
		await expect(menu.getByRole('separator')).toHaveCount(0);
	});

	test('account menu retries a single logout and ignores a confirmation for an account that disappeared', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout=work');
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		const logout = page.getByRole('menuitem', { name: 'Log out', exact: true });
		await logout.click();
		const dialog = page.getByRole('dialog', { name: 'Log out?' });
		await expect(dialog).toContainText('work@example.com');
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		await submit.click();
		await expect(dialog).toHaveAccessibleDescription(/Could not disconnect ChatGPT/);
		await expect(dialog).toContainText('work@example.com');
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/work']);
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await submit.click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/work']);
	});

	test('account menu keeps only failed accounts checked after a partial logout', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout');
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		await dialog.getByText('personal@example.com').click();
		await dialog.getByText('work@example.com').click();
		await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2);
		await submit.click();
		await expect(dialog.getByRole('alert')).toContainText('Could not disconnect ChatGPT');
		await expect(dialog.getByRole('checkbox')).toHaveCount(1);
		await expect(dialog.getByRole('checkbox', { name: /work@example\.com/u })).toBeChecked();
		await submit.click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([
			'chatgpt-subscription/personal', 'chatgpt-subscription/work', 'chatgpt-subscription/work',
		]);
	});

	test('account menu logs out of multiple subscription providers together', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout=mixed');
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		await dialog.getByRole('checkbox', { name: /personal@example\.com/u }).check();
		await dialog.getByRole('checkbox', { name: 'Kimi Desktop' }).check();
		await expect(dialog.locator('.ash-checkbox-checkmark:visible')).toHaveCount(2);
		await page.mouse.move(0, 0);
		await page.screenshot({ path: info.outputPath('subscription-multiple.png') });
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([]);
		await dialog.getByRole('button', { name: 'Log out', exact: true }).click();
		await expect(accounts).toBeFocused();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/personal', 'kimi-desktop/false']);
	});

	test('account menu confirms logout in Chinese and disconnects only desktop subscription reuse', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout=desktop&locale=zh-CN');
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const logout = page.getByRole('menuitem', { name: '退出登录', exact: true });
		const dialog = page.getByRole('dialog', { name: '确认退出？', exact: true });
		await accounts.click();
		await logout.click();
		await expect(dialog).toContainText('Kimi Desktop');
		await expect(dialog.getByRole('checkbox')).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
		await page.screenshot({ path: info.outputPath('subscription-logout-zh.png') });
		await dialog.getByRole('button', { name: '取消' }).click();
		await expect(accounts).toBeFocused();
		await accounts.click();
		await logout.click();
		await dialog.getByRole('button', { name: '退出', exact: true }).click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['kimi-desktop/false']);
	});

	async function captureCheckedBox(viewportWidth: number, margin = 0) {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: viewportWidth, height: 800 });
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const input = page.getByRole('checkbox', { name: 'Kimi Desktop' });
		await input.check();
		await expect(input).toBeChecked();
		await input.blur(); // Keep the blue focus outline out of the pixel measurement.
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready);
		const { x, y, width, height } = (await input.boundingBox())!;
		// A fractional clip would introduce its own rounding.
		const clip = { x: Math.round(x) - margin, y: Math.round(y) - margin, width: width + 2 * margin, height: height + 2 * margin };
		const pixels = await page.screenshot({ clip, path: info.outputPath(`checkbox-${viewportWidth}.png`) });
		await page.keyboard.press('Escape');
		return pixels;
	}

	suite('High-density account menu', () => {
		browserTests.use({ deviceScaleFactor: 2 });

		test('the checked box paints identically at whole and half-pixel positions', async () => {
			const { page } = browserTests;
			await openSessionsPage(page, 'catalog&subscriptionLogout=mixed');
			const even = await captureCheckedBox(1140);
			const odd = await captureCheckedBox(1141);
			expect(odd.equals(even), 'The checkmark shifted relative to the box').toBe(true);
		});
	});

	suite('Fractional-density account menu', () => {
		browserTests.use({ deviceScaleFactor: 1.25 });

		test('the checked box centers the mark inside 25 physical pixels', async () => {
			const { page } = browserTests;
			await openSessionsPage(page, 'catalog&subscriptionLogout=mixed');
			for (const width of [1140, 1141]) {
				// Leave room for rounding at the edges of Playwright's screenshot clip.
				const screenshot = await captureCheckedBox(width, 2);
				const gaps = await page.evaluate(async bytes => {
					const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
					const { width, height } = image;
					const context = new OffscreenCanvas(width, height).getContext('2d')!;
					context.drawImage(image, 0, 0);
					image.close();
					const { data } = context.getImageData(0, 0, width, height);
					// Measure the white mark against the painted blue box, ignoring rounded corners.
					const bounds = (inset: number, white: boolean) => {
						const xs: number[] = [];
						const ys: number[] = [];
						for (let y = inset; y < height - inset; y++) {
							for (let x = inset; x < width - inset; x++) {
								if ((data[(y * width + x) * 4] > 145) === white) {
									xs.push(x);
									ys.push(y);
								}
							}
						}
						if (!xs.length) throw new Error(white ? 'Missing checkmark' : 'Missing checkbox');
						return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
					};
					const box = bounds(0, false);
					const mark = bounds(6, true);
					return {
						width: box.right - box.left + 1, height: box.bottom - box.top + 1,
						left: mark.left - box.left, right: box.right - mark.right,
						top: mark.top - box.top, bottom: box.bottom - mark.bottom,
					};
				}, [...screenshot]);
				expect(gaps).toMatchObject({ width: 25, height: 25 });
				expect(gaps.left).toBe(gaps.right);
				expect(gaps.top).toBe(gaps.bottom);
			}
		});
	});

	test('account menu retires a pending confirmation if the selected account disappears', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout&locale=zh-CN');
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const logout = page.getByRole('menuitem', { name: '退出登录', exact: true });
		const dialog = page.getByRole('dialog', { name: '确认退出？', exact: true });
		await accounts.click();
		await logout.click();
		const work = dialog.getByRole('checkbox', { name: /work@example\.com/u });
		const box = (await work.boundingBox())!;
		expect(box).toMatchObject({ width: 20, height: 20 });
		await expect(work).toHaveCSS('border-radius', '6px');
		const border = await work.evaluate(input => getComputedStyle(input).borderTopColor);
		await work.hover();
		await expect(work).not.toHaveCSS('border-top-color', border);
		await work.check();
		const mark = dialog.locator('.ash-checkbox-checkmark:visible');
		await expect(work).toHaveCSS('background-color', 'rgb(35, 112, 205)');
		expect(await work.boundingBox()).toEqual(box);
		expect(await mark.boundingBox()).toEqual(box);
		await expect(mark).toHaveCSS('font-size', '16px');
		await page.mouse.move(0, 0);
		await page.screenshot({ path: info.outputPath('subscription-accounts-zh.png') });
		await page.setViewportSize({ width: 360, height: 330 });
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(page.locator('html')).toHaveAttribute('data-color-theme', theme);
			if (!theme.includes('high-contrast')) {
				await expect(work).toHaveCSS('background-color', 'rgb(37, 125, 224)');
				await expect(work).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
				await expect(mark).toHaveCSS('color', 'rgb(255, 255, 255)');
				await expect(dialog.getByRole('checkbox', { checked: false })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			}
			await expect(dialog.getByRole('button', { name: '退出', exact: true })).toBeInViewport();
			expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.screenshot({ path: info.outputPath('subscription-' + theme + '.png') });
		}
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([]);
	});

	test('account menu keeps its edge, icon alignment and footer gap across themes', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog&subscriptionLogout&locale=zh-CN');
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const menu = page.locator('.ash-sessions-sidebar-account-menu');
		const surface = menu.locator('..');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(page.locator('html')).toHaveAttribute('data-color-theme', theme);
			await accounts.click();
			await expectAccountMenuAlignment(menu, accounts);
			const settings = menu.getByRole('menuitem', { name: '设置', exact: true });
			const icon = (await settings.locator('.ash-menu-leading-slot').boundingBox())!;
			const label = (await settings.locator('.ash-button-label').boundingBox())!;
			const divider = (await menu.getByRole('separator').boundingBox())!;
			expect(divider.x - icon.x).toBeCloseTo(2);
			expect(label.x - icon.x - icon.width).toBeCloseTo(8);
			await expectMenuSurface(surface);
			if (theme === 'ash-light') await expect(settings).toHaveCSS('color', 'rgb(26, 26, 26)');
			if (theme.includes('high-contrast')) {
				await expect(surface).toHaveCSS('border-color', await menu.getByRole('separator').evaluate(el => getComputedStyle(el).borderBottomColor));
			}
			await page.screenshot({ path: info.outputPath(`account-menu-${theme}.png`) });
			await page.keyboard.press('Escape');
			await expect(accounts).toBeFocused();
		}
	});

	test('account menu keeps a single highlight when switching between pointer and keyboard', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		const menu = page.locator('.ash-sessions-account-menu');
		await expect(menu).toBeVisible();
		await accounts.click();
		await expect(menu).toBeHidden();
		await expect(accounts).toHaveAttribute('aria-expanded', 'false');
		await accounts.click();
		const openIde = menu.getByRole('menuitem', { name: 'Open IDE', exact: true });
		const highlighted = () => menu.getByRole('menuitem').evaluateAll(rows =>
			rows.filter(row => getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)').map(row => row.getAttribute('aria-label')));
		await expect(menu).toBeFocused();
		expect(await highlighted()).toEqual([]);
		await openIde.hover();
		await expect(menu).toBeFocused();
		await expect(menu.locator('.focused > button')).toHaveAccessibleName('Open IDE');
		expect(await highlighted()).toEqual(['Open IDE']);
		await page.keyboard.press('ArrowUp');
		await expect(menu.getByRole('menuitem', { name: 'API Keys', exact: true })).toBeFocused();
		expect(await highlighted()).toEqual(['API Keys']);
		await page.keyboard.press('ArrowUp');
		await expect(menu.getByRole('menuitem', { name: 'Settings', exact: true })).toBeFocused();
		expect(await highlighted()).toEqual(['Settings']);
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
	});
});

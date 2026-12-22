import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { expect, test as base } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';

const distribution = process.env.ASH_SCIENCE_DISTRIBUTION;
const trustedRoot = process.env.ASH_SCIENCE_TRUSTED_ROOT;
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide a signed Science distribution and its test root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'science-registry'), distribution, trustedRoot, 'ash.science@ash', ['ash', 'marketplace']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.skip(!distribution || !trustedRoot, 'Supply ASH_SCIENCE_DISTRIBUTION and ASH_SCIENCE_TRUSTED_ROOT for the independent marketplace package.');

async function installScience(page: Page, registry: SignedExtensionRegistry, zh = false) {
	const entry = page.locator('[data-action-id="sessions.workbench.ash.science%40ash"] button');
	const customize = page.locator('.ash-customize');
	const details = customize.locator('.ash-customize-resource-details:visible');
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	await customize.getByRole('tab', { name: zh ? '发现' : 'Discover', exact: true }).click();
	await customize.locator('.ash-segmented-control').getByRole('button', { name: zh ? '插件' : 'Plugins', exact: true }).click();
	await customize.locator('[data-resource-id^="ash.science@ash/"] .ash-customize-row-name').click();
	await expect(entry).toHaveCount(0);
	await details.getByRole('button', { name: zh ? '安装' : 'Install', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: zh ? '安装' : 'Install', exact: true }).click();
	await expect.poll(() => registry.installations(), { timeout: 60_000 }).toMatchObject([{ package: { id: registry.packageId }, state: 'installed' }]);
	const badge = entry.locator('.ash-badge');
	await expect(badge).toHaveText('Beta');
	await expect(entry).toHaveAccessibleName('Science');
	if (zh) {
		await badge.click();
	} else {
		await entry.focus();
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowDown');
		await expect(entry).toBeFocused();
		const hint = page.getByRole('tooltip').filter({ hasText: 'This feature is in beta.' });
		await expect(hint).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(hint).toBeHidden();
		await expect(entry).toBeFocused();
		await page.keyboard.press('Enter');
	}
	await expect(entry).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('.ash-catalog-header').getByRole('heading', { name: 'Science', exact: true })).toBeVisible();
	await expect(page.locator('.ash-catalog-header .ash-badge')).toHaveCount(0);
	return { entry, customize, details, science: page.locator('.ash-plugin-view') };
}

test('Installed Science uses native controls, prepares drafts and disappears on uninstall', { tag: ['@electron-app-server'] }, async ({ workbench, backendFixture }) => {
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow('electron', 'chat');
	const { entry, customize, details, science } = await installScience(page, registry);
	await expect(science.locator('iframe')).toHaveCount(0);
	await expect(science.locator('.plugin-view-tasks .ash-button:visible')).toHaveCount(4);
	await science.getByRole('button', { name: 'Next tasks' }).click();
	await expect(science.getByText('2 / 3')).toBeVisible();
	await science.getByRole('button', { name: 'Previous tasks' }).click();
	await expect(async () => {
		await science.getByRole('button', { name: 'Refresh status' }).click();
		await expect(science.locator('.plugin-view-service')).toContainText('Connected', { timeout: 1000 });
	}).toPass({ timeout: 15000 });
	await expect(science.getByText('Local analysis · Python')).toBeVisible();
	await page.screenshot({ scale: 'css', path: test.info().outputPath('science.png') });
	const find = science.getByRole('button', { name: 'Find papers or a DOI' });
	await find.click();
	const query = science.getByPlaceholder('Research topic or DOI');
	await expect(query).toBeFocused();
	await query.press('Escape');
	await expect(find).toBeFocused();
	await find.click();
	await query.fill('solar irradiance');
	await query.press('Enter');
	await expect(science).toHaveCount(0);
	const editor = new Editor(page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]'));
	await editor.waitForEditorContents(text => text.startsWith('$science') && text.includes('solar irradiance'));
	await entry.click();
	await science.getByRole('button', { name: 'Crossref', exact: true }).click();
	const search = customize.getByRole('searchbox');
	await expect(search).toHaveValue('Crossref');
	await entry.click();
	await science.getByRole('button', { name: 'Science', exact: true }).click();
	await expect(search).toHaveValue('Science');
	await customize.locator('.ash-customize-row').filter({ hasText: 'Science' }).first().click();
	await details.getByRole('button', { name: 'More Actions', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(entry).toHaveCount(0);
});

for (const [theme, scheme] of [['ash-light', 'light'], ['ash-dark', 'dark'], ['ash-high-contrast-dark', 'hcDark']] as const) {
	test.describe(`Science in ${theme}`, () => {
		test.use({
			electronUserSettings: {
				'workbench.locale': 'zh-CN', 'workbench.colorTheme': theme, 'window.autoDetectColorScheme': false, 'window.autoDetectHighContrast': false,
			}
		});
		test('Native view follows the window language and appearance', { tag: ['@electron-app-server'] }, async ({ workbench, backendFixture, application }) => {
			const page = await workbench.openAgentsWindow('electron', 'chat');
			const { science, entry } = await installScience(page, backendFixture as SignedExtensionRegistry, true);
			await expect(science.getByRole('button', { name: '开始聊天' })).toBeVisible();
			if (theme === 'ash-high-contrast-dark' && 'windows' in application) {
				const window = await application.browserWindow(page);
				try { await window.evaluate(win => win.setSize(800, 720)); }
				finally { await window.dispose(); }
				await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(800);
			}
			const beta = entry.locator('.ash-badge');
			const hint = '此功能处于 Beta 阶段，使用方式可能调整。';
			await expect(entry).toHaveAccessibleDescription(hint);
			const title = await entry.locator('.ash-button-label').boundingBox();
			const badge = await beta.boundingBox();
			expect(badge!.height).toBe(18);
			expect(badge!.x - title!.x - title!.width).toBeCloseTo(8, 0);
			expect(Math.abs(badge!.y + badge!.height / 2 - title!.y - title!.height / 2)).toBeLessThan(1);
			await expect(science.getByRole('button', { name: '三维可视化' })).toHaveAccessibleDescription('用三个数值列生成可旋转的三维散点图。');
			await expect(science.locator('.plugin-view-drawing:visible').first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(page.locator(`[data-color-scheme="${scheme}"] .ash-plugin-view`)).toBeVisible();
			const dismiss = page.locator('[data-notification-close]:visible').first();
			if (await dismiss.isVisible()) await dismiss.click();
			await page.screenshot({ scale: 'css', path: test.info().outputPath(`science-${theme}.png`) });
			await beta.hover();
			const tooltip = page.getByRole('tooltip').filter({ hasText: hint });
			await expect(tooltip).toBeVisible();
			await page.screenshot({ scale: 'css', path: test.info().outputPath(`science-${theme}-beta.png`) });
			await page.keyboard.press('Escape');
			await expect(tooltip).toBeHidden();
		});
	});
}

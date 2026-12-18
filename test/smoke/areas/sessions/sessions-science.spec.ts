import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';

test('Bundled Science opens its own workbench, creates a draft and follows provider enablement', { tag: ['@electron-app-server'] }, async ({ workbench }) => {
	const page = await workbench.openAgentsWindow('electron', 'chat');
	const entry = page.locator('[data-action-id="sessions.workbench.ash.science"] button');
	const host = page.locator('iframe.ash-webview[title="Science"]');
	const science = host.contentFrame().frameLocator('iframe');
	await entry.click({ timeout: 20000 });
	await expect(science.getByRole('heading', { name: 'Science', exact: true })).toBeVisible();
	await expect(science.locator('.card:visible')).toHaveCount(4);
	await science.getByRole('button', { name: 'Next tasks' }).click();
	await expect(science.getByText('2 / 2')).toBeVisible();
	await science.getByRole('button', { name: 'Previous tasks' }).click();
	const expectConnected = () => expect(async () => {
		await science.getByRole('button', { name: 'Refresh status' }).click();
		await expect(science.locator('.service .status')).toHaveText(['Connected', 'Connected'], { timeout: 1000 });
	}).toPass({ timeout: 15000 });
	await expectConnected();
	await page.screenshot({ scale: 'css', path: test.info().outputPath('science.png') });
	const find = science.getByRole('button', { name: 'Find papers or a DOI' });
	await find.click();
	const query = science.getByRole('textbox', { name: 'Research topic or DOI' });
	await expect(query).toBeFocused();
	await query.press('Escape');
	await expect(find).toBeFocused();
	await find.click();
	await query.fill('solar irradiance');
	await query.press('Enter');
	await expect(host).toHaveCount(0);
	const editor = new Editor(page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]'));
	await editor.waitForEditorContents(text => text.startsWith('$science') && text.includes('solar irradiance'));
	await entry.click();
	await expect(science.getByRole('button', { name: 'Start chat' })).toBeVisible();
	await science.getByRole('button', { name: /^Word/ }).click();
	const search = page.locator('.ash-customize').getByRole('searchbox');
	await expect(search).toHaveValue('Word');
	await entry.click();
	await science.getByRole('button', { name: /^Science Enabled/ }).click();
	await expect(search).toHaveValue('Science');
	await page.locator('[data-resource-id="builtIn/ash.science"]').click();
	const toggle = page.locator('.ash-customize-resource-details').getByRole('switch', { name: 'Enable extension' });
	await expect(toggle).toBeChecked();
	await toggle.press('Space');
	await expect(entry).toHaveCount(0);
	await toggle.press('Space');
	await expect(entry).toBeVisible();
	await entry.click();
	await expectConnected();
	await science.getByRole('button', { name: 'Start chat' }).click();
	await expect(host).toHaveCount(0);
	await editor.waitForEditorContents(text => text.trim() === '$science');
});

for (const theme of ['ash-dark', 'ash-high-contrast-dark']) {
	test.describe(`Science in ${theme}`, () => {
		test.use({
			electronUserSettings: {
				'workbench.locale': 'zh-CN', 'workbench.colorTheme': theme, 'window.autoDetectColorScheme': false, 'window.autoDetectHighContrast': false,
			}
		});
		test('Bundled workbench receives the window language and appearance', { tag: ['@electron-app-server'] }, async ({ workbench }) => {
			const page = await workbench.openAgentsWindow('electron', 'chat');
			await page.locator('[data-action-id="sessions.workbench.ash.science"] button').click();
			const science = page.frameLocator('iframe.ash-webview[title="Science"]').frameLocator('iframe');
			await expect(science.getByRole('button', { name: '开始聊天' })).toBeVisible();
			await expect(science.getByRole('button', { name: '三维可视化' })).toHaveAccessibleDescription('用三个数值列生成可旋转的三维散点图。');
			await expect(science.locator('html')).toHaveClass(theme.includes('contrast') ? 'high-contrast' : '');
			await expect(science.locator('html')).toHaveAttribute('lang', 'zh-CN');
			await expect(science.locator('html')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(science.locator('.drawing:visible').first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await page.screenshot({ scale: 'css', path: test.info().outputPath(`science-${theme}.png`) });
		});
	});
}

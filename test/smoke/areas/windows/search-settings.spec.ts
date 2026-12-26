import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';

test('Content search Settings supports search and Chinese labels while disconnected', { tag: ['@browser-ui', '@electron-ui'] }, async ({ workbench, restartWorkbench }) => {
	let page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.locator('.ash-settings-editor');
	await workbench.settingsEditor.selectEditorCategory('editor-suggestions');
	const search = settings.getByRole('searchbox', { name: 'Search settings', exact: true });
	await search.fill('tgrep');
	await expect(settings.getByRole('switch', { name: 'Index repositories for instant Grep' })).toBeDisabled();
	await search.fill('');
	await workbench.settingsEditor.selectGroup('application');
	await workbench.settingsEditor.selectCategory('display-language');
	await settings.getByRole('combobox', { name: 'Interface language', exact: true }).click();
	await page.getByRole('option', { name: '简体中文', exact: true }).click();
	({ workbench } = await restartWorkbench());
	page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectEditorCategory('editor-suggestions');
	await expect(page.getByRole('switch', { name: '为 Grep 启用仓库索引' })).toBeDisabled();
});

test('Content search Settings saves the backend engine and restores it after reload', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench, application }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectEditorCategory('editor-suggestions');
	const settings = page.locator('.ash-settings-editor');
	const engine = settings.getByRole('switch', { name: 'Index repositories for instant Grep' });
	await expect(engine).toBeEnabled();
	await expect(engine).toBeChecked();
	await engine.press('Space');
	await expect(engine).not.toBeChecked();
	if (target.kind === 'electron') {
		const profile = await (application as ElectronApplication).evaluate(() => process.env.ASH_HOME);
		if (!profile) { throw new Error('The test application has no isolated profile'); }
		await expect.poll(() => readFile(join(profile, 'config.toml'), 'utf8')).toMatch(/\[grep\]\s*backend = "ripgrep"/);
	}
	await page.locator('.ash-modal-editor-close').click();
	await page.reload();
	await workbench.waitForReady();
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectEditorCategory('editor-suggestions');
	await expect(engine).not.toBeChecked();
	await expect(engine).toBeEnabled();
	await engine.click();
	await expect(engine).toBeChecked();
});

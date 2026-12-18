import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { expect, test } from '../../../automation/test.js';

test.describe('Modern UI migration', () => {
	test.use({ electronUserSettings: { 'workbench.layoutStyle': 'flat' } });

	test('Modern UI migrates Flat and updates layout live', { tag: '@electron-ui' }, async ({ workbench }) => {
		await expect(workbench.element).toHaveAttribute('data-layout-style', 'flat');
		const saved = JSON.parse((await readUserSettings(workbench.element.page())).content);
		expect(saved['workbench.experimental.modernUI']).toBe(false);
		expect(saved).not.toHaveProperty(['workbench.layoutStyle']);
		await workbench.settingsEditor.openUserSettingsUI();
		await workbench.settingsEditor.selectGroup('workbench');
		await workbench.settingsEditor.selectCategory('appearance');
		const settings = workbench.settingsEditor.element;
		await settings.locator('[data-settings-item-id="workbench.experimental.modernUI"]').locator('.ash-switch-track').click();
		await expect(workbench.element).toHaveAttribute('data-layout-style', 'modern');
		await settings.locator('[data-configuration-key="window.density.layout"]').getByRole('combobox').click();
		await settings.page().getByRole('option', { name: 'Compact', exact: true }).click();
		await expect(workbench.element).toHaveClass(/modern-ui-compact/);
		await settings.locator('[data-settings-item-id="workbench.experimental.modernUIUppercaseViewHeaders"]').locator('.ash-switch-track').click();
		await expect(workbench.element).toHaveClass(/ash-uppercase-view-headers/);
	});
});

test.describe('IDE Agent settings in Simplified Chinese', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('IDE Settings opens and searches the Agents category', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ workbench }) => {
		await workbench.settingsEditor.openUserSettingsUI();
		const settings = workbench.settingsEditor.element;
		await workbench.settingsEditor.selectGroup('agents');
		await workbench.settingsEditor.selectCategory('agents');
		await expect(settings.getByRole('heading', { name: '智能体', exact: true, level: 3 })).toBeVisible();
		await expect(settings.getByRole('region', { name: '自定义 Agent', exact: true })).toBeVisible();
		await expect(settings.locator('[data-settings-tree-item-id="agents.definitions"]')).toHaveClass(/ash-settings-section-block/u);
		await expect(settings.locator('[data-settings-item-id="chat.codeReview"]')).toBeVisible();
		const search = settings.getByRole('searchbox');
		const recap = settings.locator('[data-settings-tree-group-id="chat.threadRecap.settings"]');
		const autoRecap = recap.locator('[data-settings-tree-item-id="chat.threadRecap.enabled"]');
		const recapModel = recap.locator('[data-settings-tree-item-id="chat.threadRecap"]');
		await expect(autoRecap.getByRole('switch')).toBeVisible();
		await expect(recapModel.locator('button[aria-haspopup="menu"]')).toBeVisible();
		await search.fill('@id:chat.threadRecap.enabled');
		await expect(autoRecap).toBeVisible();
		await expect(recapModel).toHaveCount(0);
		await search.fill('@id:chat.threadRecap');
		await expect(recapModel).toBeVisible();
		await expect(autoRecap).toHaveCount(0);
		await search.fill('@id:chat.codeReview');
		await expect(settings.locator('[data-settings-item-id="chat.codeReview"]')).toHaveCount(1);
		await expect(settings.locator('[data-settings-item-id="agents.definitions"]')).toHaveCount(0);
		await search.press('Escape');
		await expect(settings.getByRole('region', { name: '自定义 Agent', exact: true })).toBeVisible();
		await search.fill('@id:screenshot.globalShortcut');
		await expect(settings.getByRole('switch', { name: '允许在后台使用快照快捷键', exact: true })).toBeVisible();
		await workbench.quickaccess.runCommand('workbench.action.openKeyboardShortcuts');
		const shortcuts = workbench.page.locator('.ash-keybindings-editor');
		await shortcuts.getByRole('searchbox').fill('屏幕快照');
		await expect(shortcuts.locator('.ash-keybindings-command-id')).toHaveText('workbench.action.screenshot.capture');
	});
});

test('IDE Settings locates the memory section and protects its draft on close', { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
	await workbench.quickaccess.runCommand('ash.memories.open');
	const settings = workbench.settingsEditor.element;
	const memory = settings.locator('[data-settings-tree-item-id="memory.manage"]');
	await expect(memory).toBeVisible();
	const search = settings.getByRole('searchbox', { name: 'Search settings', exact: true });
	await search.fill('@id:memory.manage');
	await expect(settings.locator('[data-settings-tree-item-id]')).toHaveCount(1);
	await expect(memory).toBeVisible();
	await workbench.quickaccess.runCommand('ash.memories.open');
	await expect(settings.getByRole('heading', { name: 'Your Ash', exact: true, level: 3 })).toBeVisible();
	await memory.getByRole('button', { name: 'Manage saved memories', exact: true }).click();
	await memory.getByRole('button', { name: 'New memory', exact: true }).click();
	const body = memory.getByRole('textbox', { name: 'Memory content', exact: true });
	await body.fill('Unsaved IDE memory');
	const cancel = await workbench.dialogs.confirm(application, 'Confirm', 'Cancel', () => body.press('Escape'));
	expect(cancel.message).toBe('Discard unsaved memory changes?');
	await expect(body).toHaveValue('Unsaved IDE memory');
	const close = settings.getByRole('button', { name: 'Close', exact: true });
	const discard = await workbench.dialogs.confirm(application, 'Confirm', 'Discard changes', () => close.click());
	expect(discard.message).toBe('Discard unsaved memory changes?');
	await expect(settings).toBeHidden();
});

test('Built-in Media Preview settings live under Features and retain existing profile values', { tag: ['@electron-app-server'] }, async ({ workbench }, testInfo) => {
	const page = workbench.page;
	const existing = await readUserSettings(page);
	await writeUserSettings(page, '{\n  // Preview preferences\n  "mediaPreview.video.autoPlay": true,\n  "mediaPreview.video.loop": true,\n  "accessibility.verbosity.imagePreview": false,\n  "workbench.commandPalette.history": 12,\n}\n', existing.revision);
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('media-preview');
	const settings = workbench.settingsEditor.element;
	await expect(settings.locator('[data-settings-group-id="features"]')).toBeVisible();
	await expect(settings.locator('[data-tree-id="media-preview"]')).toHaveAttribute('aria-level', '2');
	await expect(settings.getByRole('heading', { name: 'Media Preview', exact: true, level: 3 })).toBeVisible();
	await expect(settings.locator('[data-settings-category-id="extension.ash.media-preview"]')).toHaveCount(0);
	const autoplay = settings.locator('[data-configuration-key="mediaPreview.video.autoPlay"]');
	const loop = settings.locator('[data-configuration-key="mediaPreview.video.loop"]');
	await expect(autoplay).toHaveAttribute('aria-checked', 'true');
	await expect(loop).toHaveAttribute('aria-checked', 'true');
	await expect(settings.locator('[data-configuration-key^="accessibility.verbosity."]')).toHaveCount(0);
	const fitPercentage = settings.locator('[data-configuration-key="mediaPreview.image.fitToWindowPercentage"]');
	await expect(fitPercentage).toHaveValue('100');
	await fitPercentage.fill('80');
	await fitPercentage.press('Tab');
	await expect.poll(async () => (await readUserSettings(page)).content).toMatch(/"mediaPreview.image.fitToWindowPercentage":\s*80/u);
	await expect(settings.locator('[data-configuration-key="mediaPreview.image.defaultZoom"]')).toBeVisible();
	await loop.focus();
	await loop.press('Space');
	await expect(loop).toHaveAttribute('aria-checked', 'false');
	await expect.poll(async () => (await readUserSettings(page)).content).not.toMatch(/"mediaPreview.video.loop":/u);
	const saved = (await readUserSettings(page)).content;
	expect(saved).toContain('// Preview preferences');
	expect(saved).toMatch(/"workbench.commandPalette.history":\s*12/u);
	await testInfo.attach('media-preview-settings', { body: await settings.screenshot(), contentType: 'image/png' });
	await settings.getByRole('searchbox').fill('@id:mediaPreview.video.loop');
	await expect(settings.locator('[data-configuration-key="mediaPreview.video.loop"]')).toHaveCount(1);
	await settings.getByRole('searchbox').fill('');
	await workbench.settingsEditor.selectCategory('accessibility');
	await settings.getByRole('searchbox').fill('@id:accessibility.verbosity.imagePreview');
	await expect(settings.locator('[data-configuration-key="accessibility.verbosity.imagePreview"]')).toHaveAttribute('aria-checked', 'false');
	await settings.getByRole('searchbox').fill('@id:accessibility.verbosity.mediaPreview');
	await expect(settings.locator('[data-configuration-key="accessibility.verbosity.mediaPreview"]')).toBeVisible();
});

test('Path rule settings use editable lists and persist removal of default rules', async ({ workbench, application, restartWorkbench, reloadWorkbench, target }, testInfo) => {
	test.setTimeout(120_000);
	for (const chinese of [false, true]) {
		await workbench.settingsEditor.openUserSettingsUI();
		let page = workbench.page;
		let settings = workbench.settingsEditor.element;
		let search = settings.getByRole('searchbox');
		await workbench.settingsEditor.selectEditorCategory('editor-files');
		await expect(settings.locator('.ash-settings-page h3')).toHaveText(chinese ? '文件' : 'Files');
		await expect(settings.locator('[data-settings-item-id="workbench.editor.openErrorDialog"]')).toBeVisible();
		await search.fill('@id:files.exclude');
		let control = settings.locator('[data-configuration-key="files.exclude"]');
		let rows = control.locator('.ash-pattern-row');
		let dsStore = control.locator('[data-pattern="**/.DS_Store"]');
		const saved = async () => JSON.parse((await readUserSettings(page)).content)['files.exclude'];
		await expect(rows).toHaveCount(6);
		await expect(control.getByRole('textbox')).toHaveCount(0);
		await expect(control).toContainText(chinese ? '在资源管理器中隐藏匹配的文件和文件夹' : 'Hide matching files and folders in Explorer');
		await search.hover();
		await expect(dsStore.locator('.ash-pattern-row-actions')).toHaveCSS('opacity', '0');
		await dsStore.focus();
		await expect(dsStore.locator('.ash-pattern-row-actions')).toHaveCSS('opacity', '1');
		await dsStore.press('ArrowDown');
		await expect(control.locator('[data-pattern="**/Thumbs.db"]')).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(dsStore).toBeFocused();
		await dsStore.press('Tab');
		await expect(dsStore.getByRole('button').first()).toBeFocused();
		const editRule = dsStore.getByRole('button', { name: chinese ? '编辑规则 **/.DS_Store' : 'Edit rule **/.DS_Store', exact: true });
		const removeRule = dsStore.getByRole('button', { name: chinese ? '移除规则 **/.DS_Store' : 'Remove rule **/.DS_Store', exact: true });
		await expect(editRule).toHaveText('');
		await expect(editRule.locator('[data-ash-icon-id="edit"]')).toBeVisible();
		await expect(removeRule).toHaveText('');
		await expect(removeRule.locator('[data-ash-icon-id="close"]')).toBeVisible();
		await page.keyboard.press('ArrowRight');
		await expect(removeRule).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(editRule).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(control.locator('.ash-pattern-editor input').first()).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(dsStore).toBeFocused();
		await dsStore.press('Delete');
		await expect(dsStore).toHaveCount(0);
		await expect.poll(saved).toEqual({ '**/.DS_Store': false });
		({ workbench, application } = await reloadWorkbench());
		page = workbench.page;
		settings = workbench.settingsEditor.element;
		search = settings.getByRole('searchbox');
		control = settings.locator('[data-configuration-key="files.exclude"]');
		rows = control.locator('.ash-pattern-row');
		dsStore = control.locator('[data-pattern="**/.DS_Store"]');
		await workbench.settingsEditor.openUserSettingsUI();
		await search.fill('@id:files.exclude');
		await expect(dsStore).toHaveCount(0);
		const add = control.getByRole('button', { name: chinese ? '添加规则' : 'Add pattern', exact: true });
		await add.click();
		const editor = control.locator('.ash-pattern-editor');
		await expect(editor.getByRole('textbox').first()).toBeFocused();
		await editor.getByRole('textbox').first().fill('**/.DS_Store');
		await editor.getByRole('textbox').first().press('Enter');
		await expect(dsStore).toBeFocused();
		await expect.poll(saved).toBeUndefined();
		await add.click();
		await editor.getByRole('textbox').first().fill('**/*.generated.js');
		await editor.getByRole('textbox').nth(1).fill('$(basename).ts');
		await editor.getByRole('textbox').nth(1).press('Enter');
		await expect.poll(saved).toEqual({ '**/*.generated.js': { when: '$(basename).ts' } });
		const custom = control.locator('[data-pattern="**/*.generated.js"]');
		await expect(custom).toBeFocused();
		await expect(custom.locator('.ash-pattern-condition')).toContainText('$(basename).ts');
		await custom.press('Enter');
		await editor.getByRole('textbox').first().fill('cancelled');
		await editor.getByRole('textbox').first().press('Escape');
		await expect(custom).toBeFocused();
		await expect(editor).toHaveCount(0);
		await expect.poll(saved).toEqual({ '**/*.generated.js': { when: '$(basename).ts' } });
		if (!chinese && target.kind === 'browser') {
			for (const [colorScheme, forcedColors, theme] of [
				['dark', 'none', 'ash-dark'], ['dark', 'active', 'ash-high-contrast-dark'],
				['light', 'active', 'ash-high-contrast-light'], ['light', 'none', 'ash-light'],
			] as const) {
				await page.emulateMedia({ colorScheme, forcedColors });
				await expect(workbench.element).toHaveAttribute('data-color-theme', theme);
				await rows.first().focus();
				await expect(rows.first()).toHaveCSS('outline-style', 'solid');
				await expect(rows.first().locator('.ash-pattern-row-actions')).toHaveCSS('opacity', '1');
				await testInfo.attach(`path-rules-${theme}`, { body: await settings.screenshot(), contentType: 'image/png' });
			}
			await page.setViewportSize({ width: 720, height: 900 });
			await expect(control).toBeVisible();
			await expect(control.getByRole('list')).toHaveCount(1);
			expect(await control.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await custom.press('Enter');
			await expect(editor.getByRole('textbox').first()).toBeFocused();
			expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await testInfo.attach('path-rules-narrow-editor', { body: await settings.screenshot(), contentType: 'image/png' });
			await editor.getByRole('textbox').first().press('Escape');
			await page.setViewportSize({ width: 1440, height: 900 });
		}
		const size = await control.boundingBox();
		expect(size!.width).toBeGreaterThan(200);
		expect(await control.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await testInfo.attach(`path-rule-settings-${chinese ? 'zh-CN' : 'en'}`, { body: await control.screenshot(), contentType: 'image/png' });
		await workbench.menus.select(application, () => control.locator('.ash-setting-item-actions-trigger').click(), [chinese ? '重置设置' : 'Reset Setting']);
		await expect(rows).toHaveCount(6);
		await expect.poll(saved).toBeUndefined();
		await search.fill('@id:explorer.autoRevealExclude');
		const reveal = settings.locator('[data-configuration-key="explorer.autoRevealExclude"]');
		await expect(reveal).toContainText(chinese ? '文件仍会显示在资源管理器中' : 'The files remain visible in Explorer');
		await expect(reveal.locator('.ash-pattern-row')).toHaveCount(0);
		if (!chinese) {
			await settings.locator('.ash-modal-editor-close').click();
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ workbench, application } = await restartWorkbench());
		}
	}
});

test('Settings maturity labels and filters work in English and Chinese', async ({ workbench, application, restartWorkbench }, testInfo) => {
	test.setTimeout(120_000);
	for (const locale of ['en', 'zh-CN']) {
		await workbench.settingsEditor.openUserSettingsUI();
		const settings = workbench.settingsEditor.element;
		const search = settings.locator('.ash-settings-search input');
		await workbench.menus.select(application, () => settings.locator('.ash-settings-search-filter').press('Enter'), [locale === 'en' ? 'Experimental' : '实验性']);
		await expect(search).toHaveValue('@tag:experimental');
		await expect(search).toBeFocused();
		const gpu = settings.locator('[data-settings-item-id="editor.experimentalGpuAcceleration"]');
		await expect(gpu).toBeVisible();
		await expect(gpu.locator('.ash-settings-maturity')).toHaveText(locale === 'en' ? 'Experimental' : '实验性');
		await expect(gpu).toHaveAccessibleDescription(locale === 'en' ? 'Experimental' : '实验性');
		await testInfo.attach(`experimental-settings-${locale}`, { body: await workbench.page.screenshot(), contentType: 'image/png' });
		await workbench.menus.select(application, () => settings.locator('.ash-settings-search-filter').press('Enter'), [locale === 'en' ? 'Stable' : '稳定']);
		await expect(search).toHaveValue('@stable');
		await expect(gpu).not.toBeVisible();
		await expect(settings.locator('[data-settings-item-id="editor.fontFamily"]')).toBeVisible();
		await settings.locator('.ash-modal-editor-close').click();
		if (locale === 'en') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ workbench, application } = await restartWorkbench());
		}
	}
});

test('Configure Editors opens workbench editor settings from the title menu in English and Chinese', async ({ workbench, application, restartWorkbench }) => {
	for (const locale of ['en', 'zh-CN']) {
		const page = workbench.page;
		await workbench.quickaccess.runCommand('workbench.action.files.newUntitledFile');
		const more = page.locator('.ash-editor-title-actions:visible').getByRole('button', { name: locale === 'en' ? 'More Actions' : '更多操作', exact: true });
		const title = locale === 'en' ? 'Configure Editors' : '配置编辑器';
		const items = await workbench.menus.inspect(application, () => more.press('Enter'));
		expect(items.filter(item => item.label === title)).toHaveLength(1);
		expect(items.some(item => item.label === (locale === 'en' ? 'Ash Settings' : 'Ash 设置'))).toBe(false);
		await workbench.menus.select(application, () => more.press('Enter'), [title]);
		const settings = page.getByRole('dialog', { name: locale === 'en' ? 'Ash Settings' : 'Ash 设置', exact: true });
		const search = settings.locator('.ash-settings-search input');
		await expect(search).toHaveValue('workbench.editor');
		await expect(search).toBeFocused();
		const rows = settings.locator('.ash-settings-content-tree [data-settings-item-id]');
		await expect(rows.first()).toBeVisible();
		expect(await rows.evaluateAll(elements => elements.every(element => element.getAttribute('data-settings-item-id')?.startsWith('workbench.editor')))).toBe(true);
		await settings.locator('.ash-modal-editor-close').click();
		if (locale === 'en') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const picker = page.getByRole('dialog', { name: 'Select Display Language' });
			await picker.getByRole('combobox').fill('简体中文');
			await picker.getByRole('combobox').press('Enter');
			({ workbench, application } = await restartWorkbench());
		}
	}
});

test('accessibility signal settings validate modes and survive restart in Chinese', async ({ workbench, restartWorkbench }) => {
	let page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('accessibilitySignals');
	let settings = workbench.settingsEditor.element;
	let progress = settings.locator('[data-configuration-key="accessibility.signals.progress"]');
	const sound = progress.getByRole('textbox', { name: 'Mode 1', exact: true });
	const announcement = progress.getByRole('textbox', { name: 'Mode 2', exact: true });
	await expect(sound).toHaveValue('auto');
	await expect(announcement).toHaveValue('off');
	await sound.fill('on');
	await sound.press('Tab');
	await expect(sound).toBeEnabled();
	await announcement.fill('on');
	await announcement.press('Tab');
	await expect(settings).toContainText('Signals require sound (auto, on, off) and announcement (auto, off).');
	await announcement.fill('auto');
	await announcement.press('Tab');
	await expect(announcement).toBeEnabled();
	for (const name of ['taskCompleted', 'diffLineInserted']) {
		const mode = settings.locator(`[data-configuration-key="accessibility.signals.${name}"]`).getByRole('textbox', { name: 'Mode 1', exact: true });
		await mode.fill('on');
		await mode.press('Tab');
		await expect(mode).toBeEnabled();
	}
	const volume = settings.locator('[data-configuration-key="accessibility.signalOptions.volume"]');
	await expect(volume).toHaveValue('70');
	await volume.fill('25');
	await volume.press('Tab');
	await expect(volume).toBeEnabled();
	await settings.locator('.ash-modal-editor-close').click();
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ workbench } = await restartWorkbench());
	page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('accessibilitySignals');
	settings = workbench.settingsEditor.element;
	progress = settings.locator('[data-configuration-key="accessibility.signals.progress"]');
	await expect(progress).toContainText('进度提示');
	await expect(progress.getByRole('textbox', { name: '模式 1', exact: true })).toHaveValue('on');
	await expect(progress.getByRole('textbox', { name: '模式 2', exact: true })).toHaveValue('auto');
	await expect(settings.getByRole('spinbutton', { name: '提示音量', exact: true })).toHaveValue('25');
	const completed = settings.locator('[data-configuration-key="accessibility.signals.taskCompleted"]');
	await expect(completed).toContainText('任务完成提示');
	await expect(completed.getByRole('textbox', { name: '模式 1', exact: true })).toHaveValue('on');
	const inserted = settings.locator('[data-configuration-key="accessibility.signals.diffLineInserted"]');
	await expect(inserted).toContainText('差异新增行提示');
	await expect(inserted.getByRole('textbox', { name: '模式 1', exact: true })).toHaveValue('on');
	await expect(inserted.getByRole('textbox', { name: '模式 2', exact: true })).toHaveCount(0);
});
import { copyFile, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

test('Color settings suggest registered keys and descriptions with keyboard and mouse selection', async ({ workbench, restartWorkbench }) => {
	let page = workbench.page;
	await workbench.quickaccess.runCommand('workbench.action.openSettings');
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await settings.locator('[data-settings-group-id="workbench"]').click();
	await settings.locator('[data-settings-category-id="appearance"]').click();
	let colors = page.locator('[data-configuration-key="workbench.colorCustomizations"]');
	await colors.getByRole('button', { name: 'Add Color', exact: true }).click();
	let row = colors.locator('.ash-string-map-row').last();
	let key = row.getByRole('combobox');
	const value = row.locator('[data-pattern-part="value"]');
	await key.fill('widget.sh');
	const widgetShadow = page.getByRole('option', { name: /^widget\.shadow /u });
	await expect(widgetShadow).toContainText('Shadow around floating widgets.');
	await key.press('ArrowDown');
	await expect(widgetShadow).toHaveAttribute('aria-selected', 'true');
	await expect(widgetShadow).toHaveCSS('outline-style', 'solid');
	await expect(key).toBeFocused();
	await key.press('Enter');
	await expect(value).toBeFocused();
	await value.fill('#12345666');
	await value.press('Tab');
	await expect.poll(() => page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--ash-widget-shadow').trim())).toBe('rgba(18, 52, 86, 0.4)');

	await colors.getByRole('button', { name: 'Add Color', exact: true }).click();
	row = colors.locator('.ash-string-map-row').last();
	key = row.getByRole('combobox');
	await key.fill('sessions.input');
	const inputShadow = page.getByRole('option', { name: /^sessions\.inputShadow /u });
	await expect(inputShadow).toContainText('Shadow around the Sessions input card.');
	await key.press('Escape');
	await expect(inputShadow).toBeHidden();
	await expect(settings).toBeVisible();
	await expect(key).toBeFocused();
	await key.press('ArrowUp');
	await expect(inputShadow).toHaveAttribute('aria-selected', 'true');
	await key.press('Enter');
	await row.locator('[data-pattern-part="value"]').fill('#00000029');
	await row.locator('[data-pattern-part="value"]').press('Tab');
	await expect.poll(() => page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--ash-sessions-inputShadow').trim())).toBe('rgba(0, 0, 0, 0.16)');

	await colors.getByRole('button', { name: 'Add Color', exact: true }).click();
	row = colors.locator('.ash-string-map-row').last();
	key = row.getByRole('combobox');
	await key.fill('widget.sh');
	await expect(widgetShadow).toHaveCount(0);
	await expect(key).toHaveAttribute('aria-expanded', 'false');
	await key.fill('hover.sh');
	await page.getByRole('option', { name: /^hover\.shadow /u }).click();
	const hoverValue = row.locator('[data-pattern-part="value"]');
	await expect(hoverValue).toBeFocused();
	await hoverValue.fill('#invalid');
	await hoverValue.press('Tab');
	await expect(settings).toContainText('Invalid theme color or hex value: hover.shadow');
	await hoverValue.fill('#00000029');
	await hoverValue.press('Tab');
	await expect.poll(() => page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--ash-hover-shadow').trim())).toBe('rgba(0, 0, 0, 0.16)');
	for (const theme of ['Ash Dark', 'Ash High Contrast Dark', 'Ash High Contrast Light']) {
		await settings.locator('[data-settings-item-id="workbench.colorTheme"]').getByRole('combobox').click();
		await page.getByRole('option', { name: theme, exact: true }).click();
		key = colors.locator('.ash-string-map-row').nth(1).getByRole('combobox');
		await key.focus();
		await key.press('ArrowDown');
		await expect(inputShadow).toHaveAttribute('aria-selected', 'true');
		await expect(inputShadow).toHaveCSS('outline-style', 'solid');
		await expect(inputShadow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await key.press('Escape');
		await expect(settings).toBeVisible();
	}
	await settings.locator('.ash-modal-editor-close').click();
	await page.reload();
	await workbench.waitForReady();

	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const picker = page.getByRole('dialog', { name: 'Select Display Language' });
	await picker.getByRole('combobox').fill('简体中文');
	await picker.getByRole('combobox').press('Enter');
	({ workbench } = await restartWorkbench());
	page = workbench.page;
	colors = page.locator('[data-configuration-key="workbench.colorCustomizations"]');
	await workbench.quickaccess.runCommand('workbench.action.openSettings');
	const chineseSettings = page.getByRole('dialog', { name: 'Ash 设置' });
	await chineseSettings.locator('[data-settings-group-id="workbench"]').click();
	await chineseSettings.locator('[data-settings-category-id="appearance"]').click();
	await expect.poll(() => colors.locator('[data-pattern-part="key"]').evaluateAll(elements => elements.map(element => (element as HTMLInputElement).value))).toEqual(['widget.shadow', 'sessions.inputShadow', 'hover.shadow']);
	await expect(colors).toContainText('用方向键选择建议，再按 Enter 确认');
	await colors.locator('.ash-string-map-row').nth(1).getByRole('button').click();
	await colors.getByRole('button', { name: '添加颜色', exact: true }).click();
	key = colors.locator('.ash-string-map-row').last().getByRole('combobox');
	await key.fill('Sessions 输入卡片');
	await expect(page.getByRole('option', { name: /^sessions\.inputShadow /u })).toContainText('Sessions 输入卡片周围的阴影。');
	await key.press('Escape');
	await expect(chineseSettings).toBeVisible();
});

test('Settings sidebar stays at two levels and searches voice input inside Features', async ({ workbench }) => {
	const page = workbench.page;
	await page.keyboard.press('ControlOrMeta+,');
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	const application = settings.locator('[data-tree-id="group.application"]');
	await expect(application).toHaveAttribute('aria-level', '1');
	await expect(application).toHaveAttribute('aria-expanded', 'true');
	const language = settings.locator('[data-tree-id="display-language"]');
	await expect(language).toHaveAttribute('aria-level', '2');
	await expect(language).not.toHaveAttribute('aria-expanded');
	await expect(settings.locator('[data-settings-category-id="dictation"]')).toHaveCount(0);
	for (const group of ['workbench', 'agents']) {
		await settings.locator(`[data-settings-group-id="${group}"]`).click();
	}
	await expect(settings.locator('[role="treeitem"][aria-level="3"]')).toHaveCount(0);
	await expect(settings.locator('[data-settings-target-id]')).toHaveCount(0);
	await workbench.settingsEditor.selectGroup('features');
	const features = settings.getByRole('treeitem').filter({ has: page.locator('[data-settings-group-id="features"]') });
	await expect(features).toHaveAttribute('aria-level', '1');
	await expect(features).toHaveAttribute('aria-expanded', 'true');
	const navigation = settings.getByRole('tree', { name: 'Settings categories' });
	await navigation.focus();
	await navigation.press('ArrowDown');
	await navigation.press('Enter');
	await expect(settings.locator('[data-settings-container]')).toHaveAttribute('data-active-settings-category', 'accessibilitySignals');
	for (const [category, key] of [
		['explorer', 'explorer.autoReveal'],
		['search', 'search.maxResults'],
		['source-control', 'scm.diffDecorationsIgnoreTrimWhitespace'],
		['browser', 'workbench.externalUriOpeners'],
	]) {
		await workbench.settingsEditor.selectCategory(category!);
		await expect(settings.locator(`[data-configuration-key="${key}"]`)).toBeVisible();
	}
	await expect(settings.locator('[role="treeitem"][aria-level="3"]')).toHaveCount(0);
	await workbench.settingsEditor.selectCategory('voice-input');
	await expect(settings.getByRole('heading', { name: 'Voice input', exact: true, level: 3 })).toBeVisible();
	const search = settings.getByRole('searchbox');
	for (const query of ['dictation', 'speech', 'Voice input']) {
		await search.fill(query);
		await expect(settings.getByRole('group', { name: 'Local dictation models' })).toBeVisible();
		await expect(settings.locator('[data-settings-category-id="voice-input"]')).toBeVisible();
	}
	await search.fill('');
	await workbench.settingsEditor.selectGroup('application');
	await workbench.settingsEditor.selectCategory('display-language');
	await language.focus();
	await language.press('ArrowRight');
	await expect(language).not.toHaveAttribute('aria-expanded');
});

test('Dictation settings entry reveals Voice input in Features', async ({ workbench }) => {
	const page = workbench.page;
	await workbench.quickaccess.runCommand('workbench.action.chat.open');
	const chat = page.locator('.ash-chat-view-pane:visible');
	await chat.getByRole('button', { name: 'Dictation settings', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Dictation settings', exact: true }).click();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await expect(settings.locator('[data-settings-container]')).toHaveAttribute('data-active-settings-category', 'voice-input');
	await expect(settings.locator('[data-tree-id="voice-input"]')).toHaveAttribute('aria-selected', 'true');
	await expect(settings.getByRole('heading', { name: 'Voice input', exact: true, level: 3 })).toBeInViewport();
	await expect(settings.locator('[data-settings-category-id="dictation"]')).toHaveCount(0);
});

test('Dictation settings separate local models and cloud API connections with keyboard help', async ({ target, workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	const search = settings.getByRole('searchbox', { name: 'Search settings', exact: true });
	await search.fill('@id:dictation.inputDevice');
	const microphone = settings.locator('[data-settings-tree-item-id="dictation.inputDevice"]');
	await expect(microphone.getByRole('combobox', { name: 'Microphone', exact: true })).toContainText(/System/u);
	const models = settings.getByRole('group', { name: 'Local dictation models' });
	await search.fill('@id:dictation.model');
	await expect(models.and(settings.locator('[data-settings-tree-item-id="dictation.model"]'))).toBeVisible();
	await expect(microphone).toHaveCount(0);
	if (target.appServerMode === 'required') {
		await search.fill('@id:dictation.model.paraformer-large-online-ec6a3c64');
		const node = settings.locator('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]');
		await expect(node.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
		await expect(settings.locator('[data-settings-tree-item-id^="dictation.model."]')).toHaveCount(1);
	}
	await search.clear();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('voice-input');
	await expect(models).toBeVisible();
	await expect(models).toHaveAttribute('aria-description', /Press (?:Alt\+|⌥)F1 for accessibility help\./u);
	await workbench.settingsEditor.selectCategory('accessibility');
	const verbosity = settings.getByRole('switch', { name: 'Dictation model accessibility help' });
	await verbosity.press('Space');
	await workbench.settingsEditor.selectCategory('voice-input');
	await expect(models).not.toHaveAttribute('aria-description');
	await workbench.settingsEditor.selectCategory('accessibility');
	await verbosity.press('Space');
	await workbench.settingsEditor.selectCategory('voice-input');
	await expect(models).toHaveAttribute('aria-description');
	await expect(settings.locator('[data-configuration-key="dictation.cloudProvider"]')).toHaveCount(0);
	await models.focus();
	await page.keyboard.press('Alt+F1');
	const help = page.getByRole('dialog', { name: 'Accessibility Help' });
	await expect(help.getByRole('textbox')).toHaveValue(/Local dictation models[\s\S]*Preparation continues/);
	await help.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(models).toBeFocused();
	await page.keyboard.press('Alt+F2');
	const accessible = page.getByRole('dialog', { name: 'Accessible View', exact: true });
	await expect(accessible.getByRole('textbox')).toHaveValue(/Local dictation models/);
	await accessible.getByRole('button', { name: 'Close', exact: true }).click();
	const backend = settings.getByRole('combobox', { name: 'Dictation service' });
	await backend.click();
	await page.getByRole('option', { name: 'Cloud', exact: true }).click();
	await expect(models).toHaveCount(0);
	await expect(settings.getByRole('combobox', { name: 'Cloud dictation provider' })).toBeVisible();
	if (target.appServerMode === 'required') { await expect(settings.getByText('This cloud API service requires an API key. Configure it in Models.', { exact: true })).toBeVisible(); }
	else { await expect(settings.getByText('Could not read the dictation connection.', { exact: true })).toBeVisible(); }
	await settings.getByRole('button', { name: 'Manage API connections' }).click();
	await expect(settings.getByRole('heading', { name: 'API keys' })).toBeVisible();
	await expect(settings.locator('[data-settings-tree-group-id="dictation.models"]')).toHaveCount(0);
});

test('Voice lists supported local models and reports an unavailable connection', async ({ target, workbench }) => {
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('voice-input');
	const models = workbench.settingsEditor.element.getByRole('group', { name: 'Local dictation models' });
	await expect(models).toBeVisible();
	await expect(models.getByRole('textbox')).toHaveCount(0);
	const status = models.getByRole('status');
	if (target.appServerMode !== 'required') {
		await expect(status).toHaveText('Dictation connection is unavailable');
		return;
	}
	await expect(models.getByRole('combobox', { name: 'Dictation models' })).toBeVisible();
	const paraformer = workbench.settingsEditor.element.locator('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]');
	await expect(paraformer).toContainText('Mandarin Chinese');
	await expect(paraformer).toContainText('Not installed');
	await expect(paraformer.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
	await expect(status).toBeHidden();
});

test('Desktop Voice shares installed models and model deletion with Sessions', { tag: '@electron-app-server' }, async ({ application, target, workbench }) => {
	const source = process.env.ASH_DICTATION_MODEL_TEST_SOURCE;
	test.skip(target.kind !== 'electron' || target.appServerMode !== 'required' || !source, 'Requires the connected desktop and a prepared voice model fixture');
	if (!source || !('windows' in application)) { return; }
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('voice-input');
	const controls = settings.locator('[data-settings-tree-group-id="dictation.models"]');
	const paths = await application.evaluate(({ app }) => ({ home: process.env.ASH_HOME, userData: app.getPath('userData') }));
	if (!paths.home) throw new Error('The smoke test requires an isolated model profile');
	const profile = join(paths.userData, 'profile');
	expect(await realpath(paths.home)).toBe(await realpath(profile));
	const destination = join(profile, 'dictation-models', 'paraformer-large-online-ec6a3c64');
	await mkdir(destination, { recursive: true });
	for (const file of ['dictation-model.json', 'encoder.onnx', 'decoder.onnx', 'tokens.txt']) {
		await copyFile(join(source, file), join(destination, file));
	}
	await settings.locator('.ash-modal-editor-close').click();
	const sessionPagePromise = application.waitForEvent('window');
	await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
	const sessionsPage = await sessionPagePromise;
	await sessionsPage.locator('.ash-sessions-activity-bottom button').last().click();
	await sessionsPage.getByRole('menuitem', { name: 'Settings' }).click();
	const sessionsSettings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(sessionsSettings).getByRole('navigation').getByRole('button', { name: 'Voice', exact: true }).click();
	const installed = sessionsSettings.locator('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]');
	await expect(installed).toContainText('Ready', { timeout: 30000 });
	await expect(installed.getByRole('button', { name: 'Install', exact: true })).toBeHidden();
	await installed.getByRole('button', { name: 'Uninstall', exact: true }).click();
	await sessionsPage.getByRole('dialog').filter({ hasText: 'Uninstall paraformer-large-online-ec6a3c64?' }).getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(installed).toContainText('Not installed');
	await expect(sessionsSettings.getByRole('group', { name: 'Local dictation models' }).getByRole('status')).toHaveText('paraformer-large-online-ec6a3c64 was uninstalled.');
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('voice-input');
	await expect(controls.locator('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]')).toContainText('Not installed');
	await expect(controls.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
});

test('Workbench Sandbox settings show searchable diagnostics and directory grants', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await settings.locator('[data-settings-group-id="agents"]').click();
	await settings.locator('[data-settings-category-id="sandbox"]').click();
	const diagnostics = settings.locator('[data-settings-tree-item-id="sandbox.diagnostics"]');
	await expect(diagnostics.getByRole('heading', { name: 'Configured directory grants' })).toBeVisible();
	await expect(diagnostics.getByText('The process sandbox is selected for each command.', { exact: false })).toBeVisible();
	if (target.kind === 'browser') {
		await expect(settings.getByText('Directory grants can only be inspected by the desktop host.')).toBeVisible();
	} else {
		await expect(settings.getByText('These saved grants are an upper bound.', { exact: false })).toBeVisible();
	}
	await expect(settings.getByText('Could not load agent capabilities.')).toHaveCount(0);
	await settings.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('@id:sandbox.diagnostics');
	await expect(settings.locator('[data-settings-tree-item-id]')).toHaveCount(1);
	await expect(diagnostics).toBeVisible();
});

test('Workbench and Sessions Models share model visibility', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }) => {
	if (target.kind !== 'electron' || !('windows' in application)) return;
	const page = workbench.page;
	if (process.platform === 'darwin') {
		await (async () => {
			const snapshot = await readUserSettings(page);
			const settings = JSON.parse(snapshot.content) as Record<string, unknown>;
			settings['window.menuStyle'] = 'custom';
			await writeUserSettings(page, JSON.stringify(settings), snapshot.revision);
		})();
	}
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await settings.locator('[data-settings-group-id="agents"]').click();
	await settings.locator('[data-settings-category-id="models"]').click();
	await expect(settings.getByRole('heading', { name: /^API keys/u })).toBeVisible();
	const firstModel = settings.locator('.ash-models-settings-model-row').first();
	await expect(firstModel).toBeVisible();
	const modelLabel = await firstModel.getByRole('switch').getAttribute('aria-label');
	if (!modelLabel) throw new Error('Model visibility switch has no label');
	const modelId = await firstModel.getAttribute('data-settings-tree-item-id');
	if (!modelId) throw new Error('Model visibility row has no Settings node ID');
	const modelSwitch = settings.getByRole('switch', { name: modelLabel, exact: true });
	const initiallyVisible = await modelSwitch.isChecked();
	await modelSwitch.locator('..').locator('.ash-switch-track').click();
	await expect(modelSwitch).toHaveAttribute('aria-checked', String(!initiallyVisible));
	await expect(modelSwitch).not.toHaveAttribute('aria-busy', 'true');
	await expect(modelSwitch).toHaveAttribute('aria-checked', String(!initiallyVisible));
	await expect(settings.locator('.ash-models-settings-status')).toBeHidden();
	await settings.locator('.ash-modal-editor-close').click();
	await expect(settings).toBeHidden();
	const sessionPagePromise = application.waitForEvent('window');
	await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
	const sessionsPage = await sessionPagePromise;
	const accounts = sessionsPage.locator('.ash-sessions-activity-bottom button').last();
	await accounts.click();
	await sessionsPage.getByRole('menuitem', { name: 'Settings' }).click();
	const sessionsSettings = sessionsPage.getByRole('region', { name: 'Settings', exact: true });
	const sessionNavigation = sessionsSettingsNavigation(sessionsSettings);
	await sessionNavigation.getByRole('button', { name: 'Models', exact: true }).click();
	await sessionNavigation.getByRole('searchbox', { name: 'Search settings' }).fill(`@id:${modelId}`);
	const sessionSwitch = sessionsSettings.getByRole('switch', { name: modelLabel });
	await expect(sessionSwitch).toHaveAttribute('aria-checked', String(!initiallyVisible));
	await sessionSwitch.locator('..').locator('.ash-switch-track').click();
	await expect(sessionSwitch).toHaveAttribute('aria-checked', String(initiallyVisible));
	await expect(sessionSwitch).not.toHaveAttribute('aria-busy', 'true');
});

test('Browser Workbench and Sessions persist model visibility across page navigation', { tag: ['@browser-app-server'] }, async ({ target, workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await settings.locator('[data-settings-group-id="agents"]').click();
	await settings.locator('[data-settings-category-id="models"]').click();
	const firstModelSwitch = settings.locator('.ash-models-settings-model-row').first().getByRole('switch');
	await expect(firstModelSwitch).toBeVisible();
	const modelLabel = await firstModelSwitch.getAttribute('aria-label');
	if (!modelLabel) throw new Error('Model visibility switch has no label');
	const modelSwitch = settings.getByRole('switch', { name: modelLabel, exact: true });
	const initiallyVisible = await modelSwitch.isChecked();
	await modelSwitch.locator('..').locator('.ash-switch-track').click();
	await expect(modelSwitch).toHaveAttribute('aria-checked', String(!initiallyVisible));
	await expect(modelSwitch).not.toHaveAttribute('aria-busy', 'true');
	await settings.locator('.ash-modal-editor-close').click();
	await page.locator('[data-action-id="ash.code.open-sessions"] button').click();
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await page.getByRole('menuitem', { name: 'Settings' }).click();
	const sessionsSettings = page.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(sessionsSettings).getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Models' }).click();
	const sessionSwitch = sessionsSettings.getByRole('switch', { name: modelLabel });
	await expect(sessionSwitch).toHaveAttribute('aria-checked', String(!initiallyVisible));
	await sessionSwitch.locator('..').locator('.ash-switch-track').click();
	await expect(sessionSwitch).toHaveAttribute('aria-checked', String(initiallyVisible));
	await expect(sessionSwitch).not.toHaveAttribute('aria-busy', 'true');
	await page.keyboard.press('Escape');
	await expect(sessionsSettings).toBeHidden();
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await page.getByRole('menuitem', { name: 'Return to Workbench' }).click();
	await expect(page.locator('[data-action-id="ash.code.open-sessions"] button')).toBeVisible();
	await workbench.settingsEditor.openUserSettingsUI();
	await settings.locator('[data-settings-group-id="agents"]').click();
	await settings.locator('[data-settings-category-id="models"]').click();
	await expect(settings.getByRole('switch', { name: modelLabel })).toHaveAttribute('aria-checked', String(initiallyVisible));
});

test('Editor settings have separate pages with keyboard navigation and global search', async ({ workbench }) => {
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = workbench.settingsEditor.element;
	const editorGroup = settings.getByRole('treeitem').filter({ has: workbench.page.locator('[data-settings-group-id="editor"]') });
	await expect(editorGroup).toHaveAttribute('aria-expanded', 'false');
	const navigation = settings.getByRole('tree', { name: 'Settings categories' });
	await navigation.focus();
	await navigation.press('Home');
	const editorGroupId = (await editorGroup.getAttribute('id'))!;
	const rows = await navigation.getByRole('treeitem').count();
	for (let index = 0; index < rows && await navigation.getAttribute('aria-activedescendant') !== editorGroupId; index++) {
		await navigation.press('ArrowDown');
	}
	await expect(navigation).toHaveAttribute('aria-activedescendant', editorGroupId);
	await navigation.press('ArrowRight');
	await expect(editorGroup).toHaveAttribute('aria-expanded', 'true');
	await navigation.press('ArrowDown');
	await workbench.page.keyboard.press('Enter');
	await expect(settings.locator('.ash-settings-page h3')).toHaveText('Font');
	await expect(settings.locator('[data-settings-item-id]')).toHaveCount(4);
	const fontFamily = settings.locator('[data-configuration-key="editor.fontFamily"]');
	await expect(fontFamily).toHaveAttribute('placeholder', 'System default');
	await expect(fontFamily).toHaveValue('');
	await expect(settings.locator('[data-settings-item-id="editor.fontFamily"]')).toContainText('monospace');
	await expect(settings.locator('[data-configuration-key="editor.fontSize"]')).toHaveValue(process.platform === 'darwin' ? '12' : '14');
	for (const [category, setting] of [
		['editor-display', 'editor.renderWhitespace'],
		['editor-editing', 'editor.tabSize'],
		['editor-suggestions', 'editor.codeLens'],
		['editor-language', 'language-servers.configuration'],
		['editor-search', 'editor.find.loop'],
		['editor-diff', 'diffEditor.renderSideBySide'],
		['editor-opening', 'workbench.editor.showTabs'],
		['editor-files', 'files.autoSave'],
	]) {
		await workbench.settingsEditor.selectEditorCategory(category!);
		const control = category === 'editor-language'
			? settings.locator(`[data-settings-item-id="${setting}"]`)
			: settings.locator(`[data-configuration-key="${setting}"]`);
		await expect(control).toBeVisible();
		await expect(settings.locator('[data-configuration-key="editor.fontFamily"]')).toHaveCount(0);
	}
	const search = settings.getByRole('searchbox', { name: 'Search settings' });
	await search.fill('@id:editor.fontSize');
	await expect(settings.locator('[data-settings-item-id]')).toHaveCount(1);
	await expect(settings.getByRole('spinbutton', { name: 'Font size', exact: true })).toBeVisible();
	await search.fill('@id:editor.font*');
	await expect(settings.getByRole('combobox', { name: 'Font family: Font source', exact: true })).toBeVisible();
	await expect(settings.locator('[data-configuration-key="editor.fontSize"]')).toBeVisible();
	await expect(settings.locator('[data-configuration-key="chat.editor.fontSize"]')).toHaveCount(0);
	await search.fill('');
	await expect(settings.locator('[data-configuration-key="files.autoSave"]')).toBeVisible();
	await expect(settings.locator('[data-configuration-key="editor.fontSize"]')).toHaveCount(0);
	await workbench.quickaccess.runCommand('ash.languageServers.open');
	await expect(settings.locator('.ash-settings-page h3')).toHaveText('Language servers');
	await expect(settings.locator('[data-settings-item-id="language-servers.configuration"]')).toBeVisible();
});

test('Settings opens with editor display controls', async ({ target, workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await expect(page.locator('.ash-modal-editor')).toBeVisible();
	await workbench.settingsEditor.selectEditorCategory('editor-display');
	await expect(page.locator('.ash-settings-content-tree > .is-settings-root > .ash-settings-tree-group-title')).toBeHidden();
	await expect(page.locator('.ash-settings-card').first()).toHaveCSS('border-radius', '8px');
	await expect(page.locator('[data-configuration-key="editor.renderWhitespace"]')).toBeVisible();
	await expect(page.locator('[data-configuration-key="editor.renderControlCharacters"]')).toBeVisible();
	const rootTitle = page.locator('.ash-settings-page .is-settings-root > .ash-settings-tree-group-title');
	const rootDescription = page.locator('.ash-settings-page .is-settings-root > .ash-settings-tree-group-description');
	await expect(rootTitle).toBeHidden();
	await expect(rootDescription).toHaveCount(0);

	await workbench.settingsEditor.selectEditorCategory('editor-opening');
	await expect(page.locator('.ash-settings-page h3')).toHaveText('Tabs and groups');
	for (const [category, key] of [['editor-opening', 'workbench.editor.showTabs'], ['editor-files', 'workbench.editor.defaultBinaryEditor']]) {
		await workbench.settingsEditor.selectEditorCategory(category!);
		const row = page.locator(`[data-settings-item-id="${key}"]`);
		const control = row.getByRole('combobox');
		const [rowBounds, controlBounds] = await Promise.all([row.boundingBox(), control.boundingBox()]);
		expect(rowBounds).not.toBeNull();
		expect(controlBounds).not.toBeNull();
		expect(Math.abs(rowBounds!.x + rowBounds!.width - 16 - controlBounds!.x - controlBounds!.width)).toBeLessThanOrEqual(1);
	}

	await workbench.settingsEditor.selectEditorCategory('editor-display');
	await expect(page.getByRole('heading', { name: 'Minimap', exact: true })).toBeVisible();
	await expect(page.locator('[data-configuration-key="editor.minimap.enabled"]')).toBeVisible();
	if (target.kind === 'electron') {
		await workbench.settingsEditor.selectCategory('display-language');
		await expect(rootTitle).toBeHidden();
		await expect(rootDescription).toHaveCount(0);
		await expect(page.locator('.ash-settings-page h3')).toHaveText('Display Language');
		await workbench.settingsEditor.selectGroup('features');
		await workbench.settingsEditor.selectCategory('voice-input');
		await expect(page.getByRole('heading', { name: 'Voice input', exact: true, level: 3 })).toBeVisible();
		await expect(page.locator('.ash-settings-content-tree > .is-settings-root > .ash-settings-tree-group-title')).toBeHidden();
		await expect(page.locator('.ash-settings-content-tree > .is-settings-root > .ash-settings-tree-group-description')).toHaveCount(0);
		const voiceInput = page.locator('.ash-settings-page');
		await expect(voiceInput.getByRole('combobox', { name: 'Dictation service' })).toBeVisible();
		await expect(voiceInput.getByRole('group', { name: 'Local dictation models' })).toBeVisible();
		await expect(voiceInput.getByRole('textbox', { name: 'Local dictation model' })).toHaveCount(0);
	}
	await page.locator('[data-settings-group-id="workbench"]').click();
	await page.locator('[data-settings-category-id="startup"]').click();
	const startupNavigationRow = page.locator('.ash-tree-row', { has: page.locator('[data-settings-category-id="startup"]') });
	await expect(startupNavigationRow).not.toHaveAttribute('aria-expanded');
	await expect(page.locator('[data-settings-target-id="startup.group.startup-windows"], [data-settings-target-id="startup.group.startup-editor"]')).toHaveCount(0);
	await expect(rootTitle).toBeHidden();
	await expect(rootDescription).toHaveCount(0);
	if (target.kind === 'electron') await expect(page.locator('[data-configuration-key="window.restoreWindows"]')).toBeVisible();
	await expect(page.locator('[data-configuration-key="workbench.editor.restoreEditors"]')).toBeVisible();
	const startupEditor = page.locator('[data-configuration-key="workbench.startupEditor"]').getByRole('combobox');
	await expect(startupEditor).toBeVisible();
	const startupRow = page.locator('[data-settings-item-id="workbench.startupEditor"]');
	const [startupRowBounds, startupControlBounds] = await Promise.all([startupRow.boundingBox(), startupEditor.boundingBox()]);
	expect(startupRowBounds).not.toBeNull();
	expect(startupControlBounds).not.toBeNull();
	expect(Math.abs(startupRowBounds!.x + startupRowBounds!.width - 16 - startupControlBounds!.x - startupControlBounds!.width)).toBeLessThanOrEqual(1);
	await startupEditor.click();
	await expect(page.getByRole('option', { name: 'Welcome in empty workbench' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.locator('.ash-notification')).toHaveCount(0);
	await expect(page.locator('[data-settings-category-id="sessions"]')).toHaveCount(0);
});

test('File opening settings save through their controls and survive reloading the window', async ({ target, workbench }) => {
	const page = workbench.page;
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	const openSettings = async () => {
		await workbench.quickaccess.runCommand('workbench.action.openSettings');
		await workbench.settingsEditor.selectEditorCategory('editor-files');
		await expect(settings.getByRole('heading', { name: 'File opening', exact: true })).toBeVisible();
	};
	await openSettings();
	const dialog = settings.getByRole('switch', { name: 'File Open Error Dialog', exact: true });
	await expect(dialog).toBeChecked();
	await dialog.focus();
	await dialog.press('Space');
	await expect(dialog).not.toBeChecked();
	await expect(dialog).not.toHaveAttribute('aria-busy', 'true');
	const binary = settings.getByRole('combobox', { name: 'Default Binary Editor', exact: true });
	await binary.click();
	await page.getByRole('option', { name: 'Binary Editor', exact: true }).click();
	await expect(binary).toHaveText('Binary Editor');
	const threshold = settings.getByRole('spinbutton', { name: 'Large File Confirmation (MiB)', exact: true });
	await threshold.fill('16');
	await threshold.press('Tab');
	await expect(threshold).toBeEnabled();
	await settings.locator('.ash-modal-editor-close').click();
	await page.reload();
	await workbench.waitForReady();
	if (target.appServerMode === 'required') {
		await expect(workbench.element).toHaveAttribute('data-workbench-state', 'folder');
		await expect(page.locator('.ash-explorer').getByRole('treeitem', { name: 'main.ts', exact: true })).toBeAttached();
		await workbench.waitForUiIdle();
	}
	await openSettings();
	await expect(dialog).not.toBeChecked();
	await expect(binary).toHaveText('Binary Editor');
	await expect(threshold).toHaveValue('16');
});

test('editor settings apply immediately, persist after reload and reset to their default', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, reloadWorkbench }) => {
	let page = workbench.page;
	await page.locator('.ash-explorer').getByRole('treeitem', { name: 'main.ts', exact: true }).dblclick();
	let numbers = workbench.editors.groupAt(0).editor.element.locator('.line-numbers');
	await expect(numbers.first()).toHaveText('1');
	let settings = workbench.settingsEditor;
	await settings.openUserSettingsUI();
	await settings.selectEditorCategory('editor-display');
	await settings.element.getByRole('searchbox', { name: 'Search settings' }).fill('editor.lineNumbers');
	let row = settings.element.locator('[data-settings-item-id="editor.lineNumbers"]');
	let control = row.getByRole('switch');
	await expect(control).toBeChecked();
	await control.press('Space');
	await expect(control).not.toBeChecked();
	await expect(control).not.toHaveAttribute('aria-busy', 'true');
	await settings.element.locator('.ash-modal-editor-close').click();
	await expect(workbench.editors.groupAt(0).editor.element.locator('.view-line').first()).toContainText('const value = 1;');
	await expect(numbers).toHaveCount(0);
	({ application, workbench } = await reloadWorkbench());
	page = workbench.page;
	numbers = workbench.editors.groupAt(0).editor.element.locator('.line-numbers');
	settings = workbench.settingsEditor;
	row = settings.element.locator('[data-settings-item-id="editor.lineNumbers"]');
	control = row.getByRole('switch');
	await expect(workbench.editors.groupAt(0).editor.element.locator('.view-line').first()).toContainText('const value = 1;');
	await expect(numbers).toHaveCount(0);
	await settings.openUserSettingsUI();
	await settings.selectEditorCategory('editor-display');
	await settings.element.getByRole('searchbox', { name: 'Search settings' }).fill('editor.lineNumbers');
	await expect(control).not.toBeChecked();
	await row.hover();
	await workbench.menus.select(application, () => row.locator('.ash-setting-item-actions-trigger').click(), ['Reset Setting']);
	await expect(control).toBeChecked();
	await settings.element.locator('.ash-modal-editor-close').click();
	await expect(numbers.first()).toHaveText('1');
});

// Selectable built-in themes are contributed by the real extension host.
test('Changing the color theme does not add a modified marker', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	await page.locator('[data-settings-group-id="workbench"]').click();
	await page.locator('[data-settings-category-id="appearance"]').click();
	const setting = page.locator('[data-settings-item-id="workbench.colorTheme"]');
	const control = setting.getByRole('combobox');
	const initialHeight = (await setting.boundingBox())?.height;
	expect(initialHeight).toBeDefined();
	await control.click();
	await page.getByRole('option', { name: 'Ash Dark', exact: true }).click();
	await expect(control).toHaveText('Ash Dark');
	await expect(setting.locator('.ash-settings-indicators')).toHaveCSS('display', 'none');
	expect((await setting.boundingBox())?.height).toBeCloseTo(initialHeight!, 0);
	if (target.kind === 'browser') {
		await page.locator('.ash-settings-search-filter').click();
		await expect(page.getByRole('menuitem', { name: 'Setting ID…' })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Modified' })).toHaveCount(0);
	}
});

test('Workbench boolean settings use keyboard-operable switches', async ({ workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await expect(settings).toBeVisible();
	await settings.locator('[data-settings-group-id="workbench"]').click();
	await settings.locator('[data-settings-category-id="layout"]').click();
	const compactActivityBar = settings.getByRole('switch', { name: 'Compact Activity Bar' });
	await expect(compactActivityBar).toBeVisible();
	const initialState = await compactActivityBar.isChecked();
	await expect(compactActivityBar).toHaveAttribute('aria-checked', String(initialState));
	await compactActivityBar.focus();
	await compactActivityBar.press('Space');
	await expect(compactActivityBar).toHaveAttribute('aria-checked', String(!initialState));
	await expect(compactActivityBar).not.toHaveAttribute('aria-busy', 'true');
	await compactActivityBar.press('Space');
	await expect(compactActivityBar).toHaveAttribute('aria-checked', String(initialState));
	await expect(compactActivityBar).not.toHaveAttribute('aria-busy', 'true');
});

test('Saving a boolean setting does not move neighboring settings', async ({ workbench }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await workbench.settingsEditor.selectGroup('features');
	await workbench.settingsEditor.selectCategory('accessibility');
	const row = settings.locator('[data-settings-item-id="accessibility.verbosity.memories"]');
	const control = row.getByRole('switch', { name: 'Memories accessibility help' });
	await expect(control).toBeVisible();
	await expect(row.locator('.ash-settings-indicators')).toHaveAttribute('aria-live', 'polite');
	await expect(row.locator('.ash-settings-indicators')).toHaveCSS('clip-path', 'inset(50%)');
	const initialChecked = await control.isChecked();
	await page.evaluate(() => {
		const row = document.querySelector<HTMLElement>('[data-settings-item-id="accessibility.verbosity.memories"]')!;
		const indicator = row.querySelector<HTMLElement>('.ash-settings-indicators')!;
		const measurements: { pending: boolean; height: number; }[] = [];
		const sample = () => measurements.push({ pending: !indicator.hidden, height: row.getBoundingClientRect().height });
		const observer = new MutationObserver(sample);
		observer.observe(indicator, { attributes: true, childList: true, subtree: true });
		sample();
		(window as Window & { settingRowMeasurements?: typeof measurements; settingRowObserver?: MutationObserver; }).settingRowMeasurements = measurements;
		(window as Window & { settingRowObserver?: MutationObserver; }).settingRowObserver = observer;
	});
	for (let index = 0; index < 4; index++) {
		await row.locator('.ash-switch-track').click();
		await expect(control).toHaveAttribute('aria-checked', String(index % 2 === 0 ? !initialChecked : initialChecked));
		await expect(row.locator('.ash-settings-indicators')).toBeHidden();
	}
	const measurements = await page.evaluate(() => {
		const state = window as Window & { settingRowMeasurements?: { pending: boolean; height: number; }[]; settingRowObserver?: MutationObserver; };
		state.settingRowObserver!.disconnect();
		return state.settingRowMeasurements!;
	});
	expect(measurements.some(measurement => measurement.pending)).toBe(true);
	expect(measurements.every(measurement => Math.abs(measurement.height - measurements[0].height) <= 1)).toBe(true);
});

test.describe('Manage menu', () => {
	test.use({ openWorkspace: false });

	test('Manage menu runs its other workbench commands', async ({ application, target, workbench }) => {
		const page = workbench.page;
		const manageButton = page.getByRole('button', { name: 'Manage' });
		const layoutButton = page.getByRole('toolbar', { name: 'Title Bar global actions' })
			.locator('[data-action-id="workbench.action.toggleAuxiliaryBar"] button, [data-action-id="workbench.action.toggleChat"] button');
		const [manageBounds, layoutBounds] = await Promise.all([manageButton.boundingBox(), layoutButton.boundingBox()]);
		expect(manageBounds).not.toBeNull();
		expect(layoutBounds).not.toBeNull();
		expect(manageBounds!.x).toBeLessThan(layoutBounds!.x);
		expect(manageBounds!.y).toBeGreaterThan(layoutBounds!.y);
		await expect(manageButton.locator('.ash-dropdown-menu-indicator')).toBeHidden();
		const select = async (name: string) => {
			await workbench.menus.select(application, () => manageButton.click(), [name]);
		};

		await select('Command Palette...');
		await expect(page.getByPlaceholder('Type the name of a command to run')).toBeVisible();
		await page.keyboard.press('Escape');

		await select('Keyboard Shortcuts');
		await expect(page.locator('.ash-keybindings-editor')).toBeVisible();
		const closeEditor = page.locator('.ash-modal-editor-close');
		if (await closeEditor.isVisible()) await closeEditor.click();

		await select('Extensions');
		await expect(page.locator('[data-view-container-id="ash.extensions"]')).toBeVisible();

		await select('Run Task...');
		if (target.kind === 'browser' && target.appServerMode === 'required') {
			// Connected Web opens its authorized folder, whose Cargo manifest contributes tasks.
			await expect(page.getByPlaceholder('Select a task to run')).toBeVisible();
			await page.keyboard.press('Escape');
		} else {
			await expect(page.getByRole('region', { name: 'Notifications', exact: true })
				.getByText('Open a folder to configure tasks.', { exact: true })).toBeVisible();
		}
		await manageButton.focus();
		await workbench.menus.inspect(application, () => manageButton.press('ArrowDown'));
		await expect(manageButton).toHaveAttribute('aria-expanded', 'false');
		await expect(manageButton).toBeFocused();
	});

	test('Manage Themes menu changes the color theme', async ({ application, workbench }) => {
		const page = workbench.page;
		const open = () => page.getByRole('button', { name: 'Manage' }).click();
		const themes = await workbench.menus.inspect(application, open, ['Themes']);
		expect(themes.map(item => item.label)).toEqual(['Color Theme', 'File Icon Theme', 'Product Icon Theme']);
		await workbench.menus.select(application, open, ['Themes', 'Color Theme']);
		const picker = page.locator('.ash-quick-pick-input input');
		await expect(picker).toBeVisible();
		await picker.fill('Ash Dark');
		await picker.press('Enter');
		await expect(workbench.element).toHaveAttribute('data-color-theme', 'ash-dark');
		for (const name of ['File Icon Theme', 'Product Icon Theme']) {
			await workbench.menus.select(application, open, ['Themes', name]);
			await expect(picker).toBeVisible();
			await picker.press('Escape');
		}
	});

	test('Activity Bar Manage menu opens Settings from the welcome page', async ({ application, target, workbench }) => {
		const page = workbench.page;
		const manageButton = page.getByRole('button', { name: 'Manage' });
		await manageButton.focus();
		const tooltip = page.locator('.ash-hover', { hasText: 'Manage' });
		await expect(tooltip).toBeVisible();
		const buttonBounds = await manageButton.boundingBox();
		const tooltipBounds = await page.locator('.ash-context-view-hover', { has: tooltip }).boundingBox();
		expect(buttonBounds).not.toBeNull();
		expect(tooltipBounds).not.toBeNull();
		const viewportWidth = await page.evaluate(() => window.innerWidth);
		expect(tooltipBounds!.x).toBeGreaterThanOrEqual(0);
		expect(tooltipBounds!.x + tooltipBounds!.width).toBeLessThanOrEqual(viewportWidth);
		expect(tooltipBounds!.x).toBeGreaterThanOrEqual(buttonBounds!.x + buttonBounds!.width);
		const items = await workbench.menus.inspect(application, () => manageButton.click());
		expect(items.map(item => item.label)).toEqual([
			expect.stringMatching(/^Command Palette/), expect.stringMatching(/^Settings/), 'Extensions', 'Keyboard Shortcuts', expect.stringMatching(/^Run Task/), 'Themes',
			...(target.kind === 'electron' ? ['Check for Updates...'] : []),
		]);
		await workbench.menus.select(application, () => manageButton.click(), ['Settings']);
		await expect(page.getByRole('dialog', { name: 'Ash Settings' })).toBeVisible();
		await expect(page.locator('.ash-settings-editor')).toBeVisible();
		await workbench.settingsEditor.selectCategory('updates');
		if (target.kind === 'electron') {
			const updatePolicy = page.locator('[data-configuration-key="update.policy"]').getByRole('combobox');
			await expect(updatePolicy).toBeVisible();
			await updatePolicy.click();
			await page.getByRole('option', { name: 'Never' }).click();
			await expect(updatePolicy).toHaveText('Never');
			await updatePolicy.click();
			await page.getByRole('option', { name: 'Latest' }).click();
			await expect(updatePolicy).toHaveText('Latest');
		} else {
			await expect(page.locator('[data-configuration-key="update.policy"]')).toHaveCount(0);
		}
		await workbench.settingsEditor.selectGroup('features');
		await workbench.settingsEditor.selectCategory('source-control');
		const quickDiffWhitespace = page.locator('[data-configuration-key="scm.diffDecorationsIgnoreTrimWhitespace"]').getByRole('combobox');
		await expect(quickDiffWhitespace).toHaveCSS('height', '24px');
		if (target.appServerMode === 'required') {
			await workbench.settingsEditor.selectGroup('extensions');
			await workbench.settingsEditor.selectCategory('extension.ash.git');
			await workbench.settingsEditor.selectCategory('extension.ash.git.group.git.sync');
			const autoFetchPeriod = page.locator('[data-configuration-key="git.autofetchPeriod"]');
			await expect(autoFetchPeriod).toHaveCSS('height', '24px');
			await expect(autoFetchPeriod).toHaveCSS('width', '96px');
			await expect(autoFetchPeriod).toHaveCSS('justify-self', 'end');
			await expect(autoFetchPeriod).toHaveCSS('appearance', 'textfield');
			const autoFetch = page.locator('[data-configuration-key="git.autofetch"]').getByRole('combobox');
			await autoFetch.click();
			const autoFetchPopup = page.locator('.ash-context-view-default', { has: page.locator('.ash-select-box-list') });
			const [autoFetchBounds, popupBounds] = await Promise.all([autoFetch.boundingBox(), autoFetchPopup.boundingBox()]);
			expect(autoFetchBounds).not.toBeNull();
			expect(popupBounds).not.toBeNull();
			expect(popupBounds!.width).toBeGreaterThan(autoFetchBounds!.width);
			expect(Math.abs(popupBounds!.x + popupBounds!.width - autoFetchBounds!.x - autoFetchBounds!.width)).toBeLessThanOrEqual(1);
			await page.keyboard.press('Escape');
		}
		await page.locator('[data-settings-group-id="workbench"]').click();
		const appearanceRow = page.locator('.ash-tree-row', { has: page.locator('[data-settings-category-id="appearance"]') });
		expect(await appearanceRow.getAttribute('aria-expanded')).toBeNull();
		await expect(page.locator('[data-settings-target-id="appearance.group.theme"]')).toHaveCount(0);
		await page.locator('[data-settings-category-id="appearance"]').click();
		const appearanceGroups = page.locator('.ash-settings-content-group:not(.is-settings-root)');
		await expect(appearanceGroups.locator(':scope > .ash-settings-tree-group-title')).toHaveText(['Workbench Style', 'Color theme', 'Editor tips']);
		for (const card of await appearanceGroups.locator('.ash-settings-card').all()) {
			await expect(card).toHaveCSS('border-radius', '8px');
		}
		await expect(page.locator('[data-configuration-key="workbench.colorTheme"]').getByRole('combobox')).toBeVisible();
		const themeGroup = appearanceGroups.filter({ has: page.getByRole('heading', { name: 'Color theme', exact: true }) });
		const appearanceSettings = themeGroup.locator('.ash-configuration-setting').filter({ has: page.locator('[data-configuration-key="workbench.colorTheme"], [data-configuration-key="workbench.iconTheme"], [data-configuration-key="workbench.productIconTheme"]') });
		await expect(appearanceSettings).toHaveCount(3);
		for (const setting of await appearanceSettings.all()) {
			await expect(setting.locator('.ash-settings-indicators')).toHaveCSS('display', 'none');
			await expect(setting).toHaveCSS('height', '68px');
		}
		const modernUI = page.locator('[data-settings-item-id="workbench.experimental.modernUI"]').locator('.ash-switch-track');
		await modernUI.click();
		await expect(workbench.element).toHaveAttribute('data-layout-style', 'flat');
		await modernUI.click();
		await expect(workbench.element).toHaveAttribute('data-layout-style', 'modern');
		const density = page.locator('[data-configuration-key="window.density.layout"]');
		await expect(density).toBeVisible();
		const defaultWidth = (await density.getByRole('combobox').boundingBox())?.width;
		expect(defaultWidth).toBeDefined();
		expect(defaultWidth!).toBeLessThan(120);
		const layoutIndicator = density.locator('.ash-dropdown-indicator [data-ash-icon-id="chevron-down"]');
		await expect(layoutIndicator).toBeVisible();
		await expect(density.getByRole('combobox')).toHaveCSS('gap', '4px');
		await expect(layoutIndicator).toHaveCSS('width', '16px');
		await expect(layoutIndicator).toHaveCSS('height', '16px');
		await density.getByRole('combobox').click();
		const selectedCheck = page.locator('.ash-select-box-option-selected .ash-select-box-option-check [data-ash-icon-id="check"]');
		await expect(selectedCheck).toHaveCSS('width', '16px');
		await expect(selectedCheck).toHaveCSS('height', '16px');
		const clippedOptions = await page.locator('.ash-select-box-option-label').evaluateAll(labels => labels.some(label => label.scrollWidth > label.clientWidth));
		expect(clippedOptions).toBe(false);
		await expect(page.locator('.ash-context-view-default', { has: page.locator('.ash-select-box-list') })).toHaveCSS('border-radius', '6px');
		const fontSizes = await page.evaluate(() => {
			const trigger = document.querySelector('[data-configuration-key="window.density.layout"] .ash-dropdown-label');
			const option = document.querySelector('.ash-select-box-option-label');
			return { trigger: getComputedStyle(trigger!).fontSize, option: getComputedStyle(option!).fontSize };
		});
		expect(fontSizes.option).toBe(fontSizes.trigger);
		await page.getByRole('option', { name: 'Compact' }).click();
		await expect(density.getByRole('combobox')).toHaveText('Compact');
		await expect(workbench.element).toHaveClass(/modern-ui-compact/);
		const compactWidth = (await density.getByRole('combobox').boundingBox())?.width;
		expect(compactWidth).toBeDefined();
		// Both labels can fit inside the select's minimum width.
		expect(compactWidth!).toBeLessThanOrEqual(defaultWidth!);
		await density.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Default' }).click();
		await expect(workbench.element).not.toHaveClass(/modern-ui-compact/);
		await page.locator('[data-settings-category-id="layout"]').click();
		await expect(page.locator('[data-configuration-key="workbench.experimental.modernUI"]')).toHaveCount(0);
		for (const key of ['window.titleBarStyle', 'window.menuStyle']) {
			if (target.kind === 'electron') await expect(page.locator(`[data-configuration-key="${key}"]`)).toBeVisible();
			else await expect(page.locator(`[data-configuration-key="${key}"]`)).toHaveCount(0);
		}
		await expect(page.locator('[data-configuration-key="sessions.activityBar.location"]')).toHaveCount(0);
		if (target.kind === 'electron') {
			await expect(page.locator('[data-configuration-key="window.zoomLevel"]')).toBeVisible();
		} else {
			await expect(page.locator('[data-configuration-key="window.zoomLevel"]')).toHaveCount(0);
		}
		await workbench.settingsEditor.selectEditorCategory('editor-fonts');
		const fontSizeControl = page.locator('[data-configuration-key="editor.fontSize"]').locator('..');
		await expect(fontSizeControl).toHaveCSS('height', '24px');
		await expect(fontSizeControl).toHaveCSS('width', '96px');
		await expect(fontSizeControl).toHaveCSS('justify-self', 'end');
		await expect(page.locator('[data-settings-item-id="editor.fontFamily"]').getByRole('combobox')).toHaveCSS('height', '24px');
		await workbench.settingsEditor.selectEditorCategory('editor-display');
		await expect(page.locator('[data-configuration-key="editor.wordWrap"]').getByRole('combobox')).toHaveCSS('height', '24px');
		await workbench.settingsEditor.selectGroup('features');
		await workbench.settingsEditor.selectCategory('explorer');
		await expect(page.locator('[data-configuration-key="explorer.fileNesting.patterns"] .ash-string-map-row input').first()).toHaveCSS('height', '24px');
	});

	test('Manage menu starts a desktop update check', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, workbench }) => {
		const page = workbench.page;
		await workbench.menus.select(application, () => page.getByRole('button', { name: 'Manage' }).click(), ['Check for Updates...']);
		await expect(page.getByRole('region', { name: 'Notifications', exact: true }).getByText(/Could not check for updates\.|Ash .* is up to date\.|Ash .* is available\./)).toBeVisible({ timeout: 45_000 });
		await expect(page.getByText('Checking for updates...')).toHaveCount(0);
	});

	test('editor More Actions tooltip clears the window controls', async ({ workbench }) => {
		const page = workbench.page;
		const moreActions = page.locator('.ash-editor-title-actions').getByRole('button', { name: 'More Actions' });
		await moreActions.focus();
		const tooltip = page.locator('.ash-hover', { hasText: 'More Actions' });
		await expect(tooltip).toBeVisible();
		const buttonBounds = await moreActions.boundingBox();
		const tooltipBounds = await tooltip.boundingBox();
		expect(buttonBounds).not.toBeNull();
		expect(tooltipBounds).not.toBeNull();
		expect(tooltipBounds!.y).toBeGreaterThanOrEqual(buttonBounds!.y + buttonBounds!.height);
	});
});

test.describe('Profile usage', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('Profile usage loads from App Server in the IDE and Agent Window', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ workbench, target }) => {
		const chinese = target.kind === 'electron';
		const name = chinese ? '个人资料' : 'Profile';
		await workbench.settingsEditor.openUserSettingsUI();
		const ide = workbench.settingsEditor.element;
		await workbench.settingsEditor.selectGroup('workbench');
		await workbench.settingsEditor.selectCategory('profile');
		await expect(ide.getByRole('heading', { name, exact: true })).toBeVisible();
		await expect(ide.getByRole('slider')).toBeVisible();
		await ide.getByRole('searchbox').fill('@id:profile.usage');
		await expect(ide.locator('[data-settings-tree-item-id="profile.usage"]')).toHaveCount(1);
		await ide.locator('.ash-modal-editor-close').click();
		const page = await workbench.openAgentsWindow(target.kind);
		await page.locator('.ash-sessions-activity-bottom button').last().click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.getByRole('region', { name: chinese ? '设置' : 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const profile = navigation.getByRole('button', { name, exact: true });
		await profile.click();
		const chart = settings.getByRole('slider', { name: chinese ? 'Token 活动' : 'Token activity' });
		await expect(chart).toBeVisible();
		await expect(chart).toHaveCSS('display', 'grid');
		await expect(chart.locator('.ash-profile-cell')).toHaveCount(new Date(new Date().getFullYear(), 1, 29).getMonth() === 1 ? 366 : 365);
		await chart.press('Home');
		await chart.press('ArrowRight');
		await expect(chart).toHaveAttribute('aria-valuenow', String(Math.min(8, Number(await chart.getAttribute('aria-valuemax')))));
		await expect(chart).toBeFocused();
		await settings.getByRole('button', { name: chinese ? '每周' : 'Weekly', exact: true }).click();
		await expect(chart).toHaveClass(/weekly/);
		await settings.getByRole('button', { name: chinese ? '累计总量' : 'Cumulative', exact: true }).click();
		await expect(chart.locator('polyline')).toBeAttached();
		await settings.getByRole('button', { name: chinese ? '上一年' : 'Previous year' }).click();
		await expect(chart).toHaveAttribute('aria-valuemax', /36[56]/);
		await navigation.getByRole('button', { name: chinese ? '通用' : 'General', exact: true }).click();
		await expect(chart).toBeHidden();
		await profile.click();
		await expect(chart).toBeVisible();
	});
});

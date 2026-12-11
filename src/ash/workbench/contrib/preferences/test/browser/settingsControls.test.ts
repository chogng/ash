import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('table browser component', () => {
	const browserTests = useBrowserTests();

	test('dragging a settings select does not select its displayed value', async () => {
		const { page } = browserTests;
		await page.goto('/table.html?locale=zh-CN');
		await page.evaluate(() => window.ashTableIntegration.showSelectSettings('general', [
			{ value: 'long', label: '始终显示完整文件路径' },
		]));
		const choice = page.locator('#select-settings').getByRole('combobox', { name: 'choice', exact: true });
		const label = choice.getByText('始终显示完整文件路径', { exact: true });
		await expect(label).toBeVisible();
		const bounds = (await label.boundingBox())!;
		const y = bounds.y + bounds.height / 2;
		await page.mouse.move(bounds.x + 2, y);
		await page.mouse.down();
		await page.mouse.move(bounds.x + bounds.width - 2, y, { steps: 10 });
		const selection = await page.evaluate(() => window.getSelection()?.toString());
		await page.mouse.up();
		expect(selection).toBe('');
	});

	for (const [locale, presentation] of [['en', 'editor'], ['zh-CN', 'editor'], ['en', 'general'], ['zh-CN', 'general']] as const) {
		test(`settings selects follow the selected label within width bounds (${locale}, ${presentation})`, async function () {
			const { page } = browserTests;
			await page.goto(`/table.html?locale=${locale}`);
			const labels = locale === 'zh-CN' ? ['关', '始终显示完整文件路径'] : ['Off', 'Always show the full path'];
			await page.evaluate(({ presentation, labels }) => window.ashTableIntegration.showSelectSettings(presentation, [
				{ value: 'short', label: labels[0] }, { value: 'long', label: labels[1] },
			]), { presentation, labels });
			const root = page.locator('#select-settings');
			const choice = root.getByRole('combobox', { name: 'choice', exact: true });
			const minimum = root.getByRole('combobox', { name: 'minimum', exact: true });
			const maximum = root.getByRole('combobox', { name: 'maximum', exact: true });
			const fontRow = root.locator('[data-settings-item-id="width.font"]');
			const font = fontRow.getByRole('combobox');
			const width = (control: typeof choice) => control.evaluate(element => element.getBoundingClientRect().width);
			const choiceWidth = await width(choice);
			const choiceRight = await choice.evaluate(element => element.getBoundingClientRect().right);
			const fontWidth = await width(font);
			expect(choiceWidth).toBe(96);
			expect(await width(minimum)).toBe(96);
			expect(await width(maximum)).toBe(96);
			for (const theme of ['light', 'dark', 'hcDark', 'hcLight']) {
				await page.evaluate(name => window.ashTableIntegration.theme(name), theme);
				for (const [key, label] of [['End', labels[1]], ['Home', labels[0]]] as const) {
					await choice.focus();
					await choice.press(key);
					await page.keyboard.press('Enter');
					await expect(choice).toHaveText(label);
					await expect(choice).toBeEnabled();
					if (key === 'End') {
						expect(await width(choice)).toBeGreaterThan(choiceWidth);
						expect(await width(choice)).toBeLessThanOrEqual(240);
					} else {
						expect(await width(choice)).toBe(choiceWidth);
					}
					expect(await choice.evaluate(element => element.getBoundingClientRect().right)).toBe(choiceRight);
				}
				await maximum.press('End');
				await page.keyboard.press('Enter');
				await expect(maximum).toHaveText('A very long option label '.repeat(12));
				expect(await width(maximum)).toBe(240);
				await expect(maximum).toHaveAttribute('title', 'A very long option label '.repeat(12));
				await maximum.press('Home');
				await page.keyboard.press('Enter');
				expect(await width(maximum)).toBe(96);
				await font.press('End');
				await page.keyboard.press('Enter');
				const input = fontRow.getByRole('textbox');
				await expect(input).toBeFocused();
				await input.fill('"A custom font with a long name", serif');
				await input.press('Tab');
				await expect(font).toHaveText(locale === 'zh-CN' ? '自定义' : 'Custom');
				expect(await width(font)).toBe(96);
				expect(await width(font)).toBeLessThan(fontWidth);
				expect(await width(input)).toBeGreaterThanOrEqual(fontWidth);
				await font.press('Home');
				await page.keyboard.press('Enter');
				await expect(input).toBeHidden();
				expect(await width(font)).toBe(fontWidth);
			}
			await root.locator('[data-settings-item-id="width.maximum"]').evaluate(element => { element.style.removeProperty('grid-template-columns'); });
			await root.evaluate(element => { element.style.width = '180px'; });
			await expect.poll(() => root.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		});
	}

	for (const [locale, presentation] of [['en', 'editor'], ['zh-CN', 'editor'], ['en', 'general'], ['zh-CN', 'general']] as const) {
		test(`policy controls keep keyboard focus and explain equal-value management across themes (${locale}, ${presentation})`, async function () {
			const { page } = browserTests;
			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/table.html?locale=${locale}`);
			await page.evaluate(presentation => window.ashTableIntegration.showPolicySettings(presentation), presentation);
			const root = page.locator('#policy-settings');
			const text = root.getByRole('textbox', { name: 'Text', exact: true });
			const textRow = root.getByRole('group', { name: 'Text', exact: true });
			const actions = textRow.getByRole('button', { name: locale === 'zh-CN' ? 'Text 的更多操作' : 'More actions for Text' });
			const original = await page.evaluate(() => window.ashTableIntegration.readPolicySettings());
			for (const theme of ['dark', 'light', 'hcDark', 'hcLight']) {
				await page.evaluate(name => window.ashTableIntegration.theme(name), theme);
				await text.focus();
				await page.evaluate(() => window.ashTableIntegration.setSettingsPolicy(true));
				await expect(text).toBeDisabled();
				await expect(actions).toBeFocused();
				await expect(root.getByRole('switch', { name: 'Flag', exact: true })).toBeDisabled();
				await expect(root.getByRole('spinbutton', { name: 'Count', exact: true })).toBeDisabled();
				await expect(root.getByRole('combobox', { name: 'Channel', exact: true })).toBeDisabled();
				const descriptions = root.locator('.ash-settings-policy');
				await expect(descriptions).toHaveText(Array(4).fill(locale === 'zh-CN' ? '由管理员策略管理，无法在此更改。' : 'Managed by administrator policy. This value cannot be changed here.'));
				await expect(textRow).toHaveAccessibleDescription(new RegExp(locale === 'zh-CN' ? '由管理员策略管理' : 'Managed by administrator policy'));
				for (const width of [340, 720]) {
					await root.evaluate((element, width) => { element.style.width = `${width}px`; }, width);
					await expect.poll(() => root.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
					await expect(descriptions.first()).toBeVisible();
				}
				await actions.press('Enter');
				await expect(page.getByRole('menuitem', { name: locale === 'zh-CN' ? '重置设置' : 'Reset Setting', exact: true })).toBeDisabled();
				await page.keyboard.press('Escape');
				await page.evaluate(() => window.ashTableIntegration.setSettingsPolicy(false));
				await expect(text).toBeEnabled();
				await expect(descriptions.first()).toBeHidden();
				expect(await page.evaluate(() => window.ashTableIntegration.readPolicySettings())).toBe(original);
			}
			await text.fill('new user value');
			await text.press('Tab');
			await expect.poll(() => page.evaluate(() => window.ashTableIntegration.readPolicySettings())).toContain('new user value');
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`credential storage failure preserves saved-key state and rechecks on window focus (${locale})`, async function () {
			const { page } = browserTests;

			await page.goto(`/table.html?locale=${locale}`);
			await page.evaluate(() => {
				window.ashTableIntegration.setCredentialStorageMode('file');
				window.ashTableIntegration.showCredentialSettings();
			});
			const root = page.locator('#credential-settings');
			const key = root.locator('input[type="password"]');
			await expect(key).toHaveValue('••••••••');
			const warning = root.getByRole('status').filter({ hasText: locale === 'zh-CN' ? '访问被拒绝' : 'access was denied' });
			const storageControls = root.getByRole('button', { name: /凭据存储|系统钥匙串|加密存储|文件存储|credential storage|system keyring|encrypted storage|file storage/ });
			for (const theme of ['light', 'hcDark', 'hcLight']) {
				await page.evaluate(name => window.ashTableIntegration.theme(name), theme);
				await page.evaluate(() => window.ashTableIntegration.setCredentialStorage('accessDenied'));
				await expect(warning).toBeVisible();
				await expect(storageControls).toHaveCount(0);
				await expect(key).toBeDisabled();
				await expect(key).toHaveValue('••••••••');
				const addProvider = root.getByRole('button', { name: locale === 'zh-CN' ? '新增供应商' : 'New provider' });
				await addProvider.focus();
				await page.evaluate(() => {
					window.ashTableIntegration.setCredentialStorage('available', false);
					window.dispatchEvent(new Event('focus'));
				});
				await expect(warning).toHaveCount(0);
				await expect(key).toBeEnabled();
				await expect(key).toHaveValue('••••••••');
				await expect(addProvider).toBeFocused();
			}
			expect(await page.evaluate(() => [...window.ashTableIntegration.credentialOperations])).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`memory credential fallback stays usable and keyboard authorization restores persistence (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/table.html?locale=${locale}`);
			await page.evaluate(() => {
				window.ashTableIntegration.setCredentialStorageMode('encrypted');
				window.ashTableIntegration.setCredentialStorageType('in-memory');
				window.ashTableIntegration.setCredentialStorage('accessDenied');
				window.ashTableIntegration.showCredentialSettings();
			});
			const root = page.locator('#credential-settings');
			const warning = root.getByRole('status').filter({ hasText: locale === 'zh-CN' ? '退出 Ash' : 'lost when Ash exits' });
			const key = root.locator('input[type="password"]');
			await expect(warning).toBeVisible();
			await expect(key).toBeEnabled();
			expect(await page.evaluate(() => [...window.ashTableIntegration.credentialOperations])).toEqual([]);
			const authorize = root.getByRole('button', { name: locale === 'zh-CN' ? '授权系统钥匙串' : 'Authorize system keyring' });
			await authorize.focus();
			await page.keyboard.press('Enter');
			await expect(warning).toHaveCount(0);
			await expect(authorize).toHaveCount(0);
			await expect(key).toBeFocused();
			expect(await page.evaluate(() => [...window.ashTableIntegration.credentialOperations])).toEqual(['authorize']);
		});
	}

	for (const scale of [1, 1.25, 1.5, 2]) {
		suite(`Table layout at ${scale * 100}% display scale`, () => {
			browserTests.use({ deviceScaleFactor: scale });
			test('model rows resize without horizontal overflow or resize observation errors', async function () {
				const { page } = browserTests;

				const errors: string[] = [];
				page.on('pageerror', error => errors.push(error.message));
				await page.goto('/table.html');
				await expect.poll(async () => ({ initialized: await page.evaluate(() => !!window.ashTableIntegration), errors })).toEqual({ initialized: true, errors: [] });
				expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);
				const models = page.locator('[data-settings-tree-group-id="dictation.models"]');
				await expect(models.locator('[data-settings-tree-item-id^="dictation.model."]')).toHaveCount(2);
				for (const theme of ['light', 'hcDark', 'hcLight']) {
					await page.evaluate(name => window.ashTableIntegration.theme(name), theme);
					for (const width of [760, 340, 760]) {
						await page.evaluate(width => { document.getElementById('models')!.style.width = `${width}px`; }, width);
						await expect.poll(() => models.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
					}
				}
				await page.evaluate(() => window.ashTableIntegration.dispose());
				await expect(models).toHaveCount(0);
				expect(errors).toEqual([]);
			});
		});
	}

	test('model rows install, preserve progress focus, cancel, select and uninstall models', async function () {
		const { page } = browserTests;

		await page.goto('/table.html');
		const models = page.locator('[data-settings-tree-group-id="dictation.models"]');
		const selector = models.getByRole('combobox', { name: 'Dictation models', exact: true });
		await expect(models.getByRole('heading', { name: 'Local dictation models' })).toBeVisible();
		await expect(models.getByRole('textbox')).toHaveCount(0);
		const missing = models.locator('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]');
		const installed = models.locator('[data-settings-tree-item-id="dictation.model.imported-model"]');
		await expect(missing.getByRole('heading')).toHaveText('paraformer-large-online-ec6a3c64');
		await expect(missing).toContainText('Best for Mandarin Chinese, English, Chinese');
		await expect(missing).toContainText('Download size 227.3 MiB');
		await expect(missing.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
		await expect(selector).toHaveText('imported-model');
		await expect(selector).toBeDisabled();
		await missing.getByRole('button', { name: 'Install', exact: true }).press('Enter');
		const cancel = missing.getByRole('button', { name: 'Cancel', exact: true });
		await expect(cancel).toBeFocused();
		await expect(missing.getByRole('status')).toHaveText('Checking model files…');
		const progressbar = missing.getByRole('progressbar', { name: 'Voice model preparation' });
		await expect(progressbar).toBeVisible();
		await expect(progressbar).not.toHaveAttribute('value');
		await expect(installed.getByRole('progressbar')).toHaveCount(0);
		for (const percent of [0, 9, 10, 99, 100]) {
			await page.evaluate(percent => window.ashTableIntegration.progress(percent), percent);
			await expect(missing.getByRole('status')).toHaveText('Downloading ' + percent + '%');
			await expect.poll(() => progressbar.evaluate((element: HTMLProgressElement) => Math.floor(element.value * 100))).toBe(percent);
			await expect(cancel).toBeFocused();
		}
		await page.locator('#models').evaluate(element => { element.style.width = '340px'; });
		await page.evaluate(() => window.ashTableIntegration.progress(62));
		await expect(missing.getByRole('status')).toHaveText('Downloading 62%');
		await expect(cancel).toBeVisible();
		await page.locator('#models').evaluate(element => { element.style.removeProperty('width'); });
		await cancel.press('Enter');
		await expect(missing.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
		await expect(missing.getByRole('status')).toHaveText('Model preparation cancelled.');
		await expect(missing.getByRole('progressbar')).toHaveCount(0);
		await missing.getByRole('button', { name: 'Install', exact: true }).click();
		await page.evaluate(() => window.ashTableIntegration.finish());
		const completedAction = missing.getByRole('button', { name: 'Uninstall', exact: true });
		await expect(completedAction).toBeFocused();
		await expect(completedAction).toHaveClass(/\bash-button-danger\b/u);
		await expect(missing.getByRole('status')).toHaveText('Ready');
		await expect(selector).toBeEnabled();
		await selector.press('Enter');
		await page.getByRole('option', { name: 'imported-model', exact: true }).click();
		await expect(selector).toHaveText('imported-model');
		await expect(installed.getByRole('status')).toHaveText('Ready');
		const uninstall = installed.getByRole('button', { name: 'Uninstall', exact: true });
		await expect(uninstall).toHaveClass(/ash-button-danger/u);
		await uninstall.press('Enter');
		const confirm = page.getByRole('dialog').filter({ hasText: 'Uninstall imported-model?' });
		await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(uninstall).toBeEnabled();
		await uninstall.click();
		await confirm.getByRole('button', { name: 'Uninstall', exact: true }).click();
		await expect(installed).toContainText('Not installed');
		await expect(selector).toHaveText('paraformer-large-online-ec6a3c64');
		await expect(selector).toBeDisabled();

		expect(await page.evaluate(() => window.ashTableIntegration.operations)).toEqual([
			'install:paraformer-large-online-ec6a3c64', 'cancel:paraformer-large-online-ec6a3c64',
			'install:paraformer-large-online-ec6a3c64', 'uninstall:imported-model',
		]);
	});

	test('model actions are keyboard accessible and translated', async function () {
		const { page } = browserTests;

		await page.goto('/table.html?locale=zh-CN&noInstalledModels');
		const models = page.locator('[data-settings-tree-group-id="dictation.models"]');
		await expect(models.locator('[data-settings-tree-item-id^="dictation.model."]')).toHaveCount(1);
		const install = models.getByRole('button', { name: '安装', exact: true });
		await models.getByRole('group', { name: '本地听写模型' }).focus();
		await page.keyboard.press('Tab');
		await expect(install).toBeFocused();
		for (const theme of ['light', 'dark', 'hcLight', 'hcDark']) {
			await page.evaluate(name => window.ashTableIntegration.theme(name), theme);
			expect(await install.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
		}
		await expect(models.getByRole('heading', { name: '本地听写模型' })).toBeVisible();
		await expect(models).toContainText('适合 普通话, 英语, 中文');
		await expect(models).toContainText('下载大小 227.3 MiB');
		const selector = models.getByRole('combobox', { name: '听写模型', exact: true });
		await expect(selector).toHaveText('无');
		await expect(selector).toBeDisabled();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`healthy credential storage stays out of API keys (${locale})`, async function () {
			const { page } = browserTests;

			await page.goto(`/table.html?locale=${locale}`);
			await page.evaluate(() => window.ashTableIntegration.showCredentialSettings());
			const root = page.locator('#credential-settings');
			const apiAccess = root.locator('[data-settings-tree-group-id="models.providers"]');
			await expect(apiAccess.getByRole('heading', { name: locale === 'zh-CN' ? 'API 密钥' : 'API keys', exact: true })).toBeVisible();
			const key = apiAccess.locator('input[type="password"]');
			await expect(key).toHaveAttribute('placeholder', locale === 'zh-CN' ? '输入 API 密钥' : 'Enter an API key');
			for (const mode of ['file', 'encrypted'] as const) {
				await page.evaluate(mode => window.ashTableIntegration.setCredentialStorageMode(mode), mode);
				await expect(key).toHaveValue('••••••••');
				await expect(key).toBeEnabled();
				await expect(apiAccess.getByRole('status')).toHaveCount(0);
				await expect(apiAccess.getByRole('button')).toHaveCount(1);
			}
			expect(await page.evaluate(() => [...window.ashTableIntegration.credentialOperations])).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Codebase Grep uses the shared switch and saves backend revisions with the keyboard (${locale})`, async function () {
			const { page } = browserTests;

			await page.goto(`/table.html?locale=${locale}`);
			await page.evaluate(() => window.ashTableIntegration.showCodebaseSettings());
			const root = page.locator('#codebase-settings');
			const engine = root.getByRole('switch', { name: locale === 'zh-CN' ? '为 Grep 启用仓库索引' : 'Index repositories for instant Grep', exact: true });
			await expect(engine).toBeEnabled();
			await expect(engine).toBeChecked();
			await engine.focus();
			await page.keyboard.press('Space');
			await expect(engine).not.toBeChecked();
			await expect(root.locator('[role="status"]')).toBeEmpty();
			await expect(engine).toBeFocused();
			expect(await page.evaluate(() => window.ashTableIntegration.searchSaved)).toEqual(['ripgrep']);
			await page.keyboard.press('Space');
			await expect(engine).toBeChecked();
			await expect(root.locator('[role="status"]')).toBeEmpty();
			expect(await page.evaluate(() => window.ashTableIntegration.searchSaved)).toEqual(['ripgrep', 'tgrep']);
		});
	}
});

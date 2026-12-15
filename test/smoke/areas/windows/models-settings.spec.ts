import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import type { Locator } from '@playwright/test';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

const representativeModelNames = ['Sol 6.1', 'Sonnet 5.5', 'Gemini 3.8 Flash', 'Grok 4.7', 'Kimi K3', 'DeepSeek V4.1 Flash', 'GLM-5.3', 'Muse Spark 1.3'];
const credentialStorageControl = /凭据存储|系统钥匙串|加密存储|文件存储|credential storage|system keyring|encrypted storage|file storage/;

for (const locale of ['en', 'zh-CN']) {
	test(`Development credentials persist across Desktop restarts and provider deletion removes their files (${locale})`, { tag: ['@electron-app-server'] }, async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ash-development-credentials-'));
		const profile = join(directory, 'profile');
		await mkdir(profile);
		await writeFile(join(profile, 'settings.json'), JSON.stringify({ 'workbench.locale': locale }));
		const chinese = locale === 'zh-CN';
		const credential = 'synthetic-development-key';
		const options = { appServerMode: 'required' as const, userDataDirectory: directory, useInMemorySecretStorage: false, environment: { ...process.env, ASH_DEV_APP_SERVER_RELOAD: '1' } };
		const expectCompactFields = async (card: Locator): Promise<void> => {
			const fields = card.locator('.ash-settings-card > .ash-settings-field-row > .ash-input-box-field, .ash-settings-card > .ash-settings-field-row .ash-select-box-button');
			await expect(fields).toHaveCount(4);
			const heights = await fields.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
			expect(heights).toEqual([28, 28, 28, 28]);
		};
		let desktop: Awaited<ReturnType<typeof launchElectron>> | undefined;
		try {
			const openModels = async (): Promise<Locator> => {
				const workbench = desktop!.driver.workbench;
				await workbench.settingsEditor.openUserSettingsUI();
				await workbench.settingsEditor.selectGroup('agents');
				await workbench.settingsEditor.selectCategory('models');
				const settings = workbench.settingsEditor.element;
				await expect(settings.locator('[data-settings-tree-item-id^="models.providers."]:not([data-settings-tree-item-id^="models.providers.custom-"]):has(input[type="password"]) input[type="password"]').first()).toBeEnabled();
				await expect(settings.getByRole('status').filter({ hasText: /凭据以未加密形式|Credentials are stored without encryption/ })).toHaveCount(0);
				await expect(settings.getByRole('button', { name: credentialStorageControl })).toHaveCount(0);
				return settings;
			};
			desktop = await launchElectron(options);
			const settings = await openModels();
			await settings.getByRole('button', { name: chinese ? '新增供应商' : 'New provider', exact: true }).click();
			const card = settings.locator('[data-settings-tree-item-id^="models.providers.custom-"]').first();
			await expectCompactFields(card);
			const apiFormatName = chinese ? 'API 格式' : 'API format';
			const format = card.getByRole('combobox', { name: apiFormatName, exact: true });
			await expect(format).toHaveText('responses');
			await format.click();
			await desktop.driver.workbench.page.getByRole('option', { name: 'chat completion', exact: true }).click();
			await expect(format).toHaveText('chat completion');
			await card.getByRole('textbox', { name: chinese ? '供应商名称' : 'Provider name', exact: true }).fill('Development fixture');
			const url = card.getByRole('textbox', { name: 'Base URL', exact: true });
			await url.fill('https://example.invalid/v1');
			await url.press('Tab');
			const input = card.locator('input[type="password"]');
			await input.fill(credential);
			await input.press('Tab');
			await expect(input).toHaveValue('••••••••');
			const values = join(profile, 'development-secrets/values');
			await expect.poll(async () => {
				const files = await readdir(values);
				return (await Promise.all(files.map(file => readFile(join(values, file))))).some(value => value.includes(credential));
			}).toBe(true);
			if (process.platform !== 'win32') {
				expect((await stat(join(profile, 'development-secrets'))).mode & 0o777).toBe(0o700);
				expect((await stat(values)).mode & 0o777).toBe(0o700);
				for (const file of await readdir(values)) expect((await stat(join(values, file))).mode & 0o777).toBe(0o600);
			}
			await desktop.close();
			desktop = await launchElectron(options);
			const restored = (await openModels()).locator('[data-settings-tree-item-id^="models.providers.custom-"]').filter({ has: desktop.driver.workbench.page.getByRole('textbox', { name: chinese ? '供应商名称' : 'Provider name', exact: true }) }).first();
			await expect(restored.getByRole('textbox', { name: chinese ? '供应商名称' : 'Provider name', exact: true })).toHaveValue('Development fixture');
			await expect(restored.locator('input[type="password"]')).toHaveValue('••••••••');
			expect(await readFile(join(profile, 'development-secrets/storage-mode'), 'utf8')).toBe('file');
			await desktop.driver.workbench.settingsEditor.element.locator('.ash-modal-editor-close').click();
			const peer = await desktop.driver.workbench.openAgentsWindow('electron');
			await new QuickAccess(peer).runCommand('workbench.action.chat.manage');
			await expect(peer.getByRole('tablist', { name: chinese ? '模型供应商' : 'Model providers' })).toHaveCount(0);
			await peer.getByRole('button', { name: chinese ? 'API 密钥' : 'API Keys', exact: true }).click();
			const peerCard = peer.locator('[data-settings-tree-item-id^="models.providers.custom-"]');
			await peer.getByRole('button', { name: chinese ? '编辑供应商 Development fixture' : 'Edit provider Development fixture', exact: true }).click();
			const edit = peer.getByRole('dialog', { name: chinese ? '编辑供应商' : 'Edit provider', exact: true });
			await expect(edit.getByRole('textbox', { name: chinese ? '供应商名称' : 'Provider name', exact: true })).toHaveValue('Development fixture');
			await expect(edit.getByRole('button', { name: credentialStorageControl })).toHaveCount(0);
			await expect(edit.locator('input[type="password"]')).toHaveCount(0);
			const peerFormat = edit.getByRole('combobox', { name: apiFormatName, exact: true });
			await expect(peerFormat).toHaveText('chat completion');
			await peerFormat.click();
			await expect(peer.getByRole('listbox').getByRole('option')).toHaveText(['responses', 'chat completion', 'messages']);
			await peer.keyboard.press('Escape');
			await edit.getByRole('button', { name: chinese ? '取消' : 'Cancel', exact: true }).click();
			await expect(peerCard.getByRole('button', { name: chinese ? '测试模型' : 'Test models', exact: true })).toBeVisible();
			const screenshot = test.info().outputPath('custom-provider-fields.png');
			await peerCard.screenshot({ path: screenshot });
			await test.info().attach('Custom provider fields', { path: screenshot, contentType: 'image/png' });
			await desktop.driver.workbench.quickaccess.runCommand('workbench.action.chat.manage');
			await restored.locator('details > summary').click();
			const remove = restored.getByRole('button', { name: chinese ? '删除供应商' : 'Delete provider', exact: true });
			const dialogs = desktop.driver.workbench.dialogs;
			const cancelled = await dialogs.confirm(desktop.application, chinese ? '确认' : 'Confirm', chinese ? '取消' : 'Cancel', () => remove.click());
			expect(cancelled.message).toContain('Development fixture');
			await expect(restored).toBeVisible();
			await expect(remove).toBeEnabled();
			await dialogs.confirm(desktop.application, chinese ? '确认' : 'Confirm', chinese ? '确认' : 'Confirm', () => remove.click());
			await expect(restored).toHaveCount(0);
			await expect(peerCard).toHaveCount(0);
			await expect.poll(async () => {
				const files = await readdir(values);
				return (await Promise.all(files.map(file => readFile(join(values, file))))).some(value => value.includes(credential));
			}).toBe(false);
			await expect(desktop.driver.workbench.settingsEditor.element.getByRole('button', { name: chinese ? '新增供应商' : 'New provider', exact: true })).toBeFocused();

		} finally {
			try { await desktop?.close(); }
			finally { await rm(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 }); }
		}
	});
}

for (const locale of ['en', 'zh-CN']) {
	test.describe(`Model management navigation (${locale})`, () => {
		test.use({ electronUserSettings: { 'workbench.locale': locale, 'workbench.settings.editor': 'json' } });
		test('Models management opens Models settings directly and clears previous filters', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ workbench, target }) => {
			const page = workbench.page;
			const chinese = locale === 'zh-CN';
			await workbench.quickaccess.runCommand('workbench.action.chat.manage');
			const settings = page.getByRole('dialog', { name: chinese ? 'Ash 设置' : 'Ash Settings', exact: true });
			await expect(settings).toBeVisible();
			const category = settings.getByRole('treeitem').filter({ has: page.locator('[data-settings-category-id="models"]') });
			await expect(category).toHaveAttribute('aria-selected', 'true');
			await expect(settings.getByRole('button', { name: chinese ? '新增供应商' : 'New provider', exact: true })).toBeVisible();
			await expect(settings.locator('.ash-chat-models-catalog')).toHaveCount(1);
			await expect(page.locator('.ash-models-management-editor')).toHaveCount(0);
			const search = settings.getByRole('searchbox', { name: chinese ? '搜索设置' : 'Search settings', exact: true });
			await expect(settings.getByRole('combobox', { name: chinese ? '搜索模型' : 'Search models', exact: true })).toBeFocused();
			await search.fill('synthetic-missing-model');
			await workbench.quickaccess.runCommand('workbench.action.chat.manage');
			await expect(settings).toHaveCount(1);
			await expect(search).toHaveValue('');
			await expect(settings.getByRole('combobox', { name: chinese ? '搜索模型' : 'Search models', exact: true })).toBeFocused();
			await expect(category).toHaveAttribute('aria-selected', 'true');
			const modelSearch = settings.getByRole('combobox', { name: chinese ? '搜索模型' : 'Search models', exact: true });
			await modelSearch.focus();
			await modelSearch.press('Alt+F1');
			const help = page.getByRole('dialog', { name: chinese ? '无障碍帮助' : 'Accessibility Help', exact: true });
			await expect(help.getByRole('textbox')).toHaveValue(/API key/);
			await help.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true }).click();
			await expect(modelSearch).toBeFocused();
			if (target.appServerMode === 'required') {
				await expect(settings.locator('.ash-chat-models-provider > h5').first()).toBeVisible();
				await expect(settings.locator('.ash-chat-models-filters, .ash-models-settings-expand')).toHaveCount(0);
				await expect(settings.locator('.ash-chat-models-provider').getByRole('switch')).toHaveCount(0);
				await modelSearch.focus();
				await modelSearch.press('Alt+F1');
				await expect(help.getByRole('textbox')).toHaveValue(chinese ? /供应商标题下列出全部模型/ : /all models under provider headings/);
				await help.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true }).click();
				await expect(modelSearch).toBeFocused();
			}
			await test.info().attach(`models-settings-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		});

		test('Models settings reports the same maximum context in hover and Accessible View when the input budget changes', { tag: ['@electron-app-server'] }, async ({ workbench }) => {
			const page = workbench.page;
			const chinese = locale === 'zh-CN';
			await workbench.quickaccess.runCommand('workbench.action.chat.manage');
			const settings = page.getByRole('dialog', { name: chinese ? 'Ash 设置' : 'Ash Settings', exact: true });
			const search = settings.getByRole('combobox', { name: chinese ? '搜索模型' : 'Search models', exact: true });
			await search.fill('openai/gpt-6.1-sol');
			const context = settings.getByRole('button', { name: chinese ? 'Sol 6.1 的上下文容量' : 'Context size for Sol 6.1', exact: true });
			const modelSwitch = settings.getByRole('switch', { name: chinese ? '在模型选择器中显示Sol 6.1' : 'Show Sol 6.1 in model picker', exact: true });
			const maxContext = chinese ? /最大上下文：872,000\s+个\s+token/ : /Max\s+context:\s+872,000\s+tokens/;
			const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
			const initialMode = await context.getAttribute('aria-pressed');
			const initialBudget = await context.getAttribute('aria-description');
			const assertDetails = async (): Promise<void> => {
				await modelSwitch.focus();
				await modelSwitch.press(`${modifier}+k`);
				await modelSwitch.press(`${modifier}+i`);
				await expect(page.getByRole('tooltip')).toContainText(maxContext);
				await page.keyboard.press('Escape');
				await search.focus();
				await search.press('Alt+F2');
				const accessible = page.getByRole('dialog', { name: chinese ? '无障碍视图' : 'Accessible View', exact: true });
				await expect(accessible.getByRole('textbox')).toHaveValue(maxContext);
				await accessible.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true }).click();
				await expect(search).toBeFocused();
			};
			await assertDetails();
			await context.press('Space');
			await expect(context).toHaveAttribute('aria-pressed', initialMode === 'true' ? 'false' : 'true');
			await expect(context).not.toHaveAttribute('aria-description', initialBudget!);
			await assertDetails();
		});
	});
}

test('More Models in the IDE chat picker opens Models settings directly', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ workbench }) => {
	const page = workbench.page;
	if (!await page.locator('.ash-chat-view-pane').isVisible()) { await workbench.quickaccess.runCommand('workbench.action.toggleAuxiliaryBar'); }
	await page.locator('.ash-chat-view-pane .ash-chat-input-model-action').press('ArrowDown');
	const picker = page.locator('.ash-chat-model-picker');
	await picker.getByRole('menuitem', { name: 'More Models', exact: true }).click();
	await expect(picker).toBeHidden();
	const settings = page.getByRole('dialog', { name: 'Ash Settings', exact: true });
	await expect(settings).toBeVisible();
	await expect(settings.getByRole('combobox', { name: 'Search models', exact: true })).toBeFocused();
	await expect(settings.getByRole('button', { name: 'New provider', exact: true })).toBeVisible();
	const catalog = settings.locator('[data-settings-tree-group-id="models.catalog"]');
	await expect(catalog).toHaveCount(1);
	const modelRows = catalog.locator('.ash-models-settings-model-row[data-settings-tree-item-id]');
	await expect(modelRows.first()).toBeVisible();
	const firstModelId = await modelRows.first().getAttribute('data-settings-tree-item-id');
	await settings.getByRole('searchbox', { name: 'Search settings', exact: true }).fill(`@id:${firstModelId}`);
	await expect(modelRows).toHaveCount(1);
	await expect(modelRows.first()).toHaveAttribute('data-settings-tree-item-id', firstModelId!);
	await expect(page.locator('.ash-models-management-editor')).toHaveCount(0);
});

for (const host of ['Workbench', 'Sessions']) {
	test(`${host} Models settings separates model, subscription and API cards`, { tag: ['@electron-app-server'] }, async ({ workbench, target }) => {
		const page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		const commands = new QuickAccess(page);
		await commands.runCommand('workbench.action.chat.manage');
		const settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		const catalog = settings.locator('.ash-chat-models-catalog');
		const modelCard = settings.locator('[data-settings-tree-group-id="models.catalog"]');
		const subscriptions = settings.locator('[data-settings-tree-group-id="models.subscriptions"]');
		const api = settings.locator('[data-settings-tree-group-id="models.providers"]');
		await expect(modelCard).toHaveCount(1);
		await expect(subscriptions).toHaveCount(1);
		await expect(api).toHaveCount(1);
		await expect(catalog.locator('.ash-chat-models-provider')).toHaveCount(0);
		await expect(catalog.locator('input[type="password"]')).toHaveCount(0);
		await expect(subscriptions.getByRole('switch')).toHaveCount(0);
		await expect(subscriptions.getByRole('button', { name: 'Manage accounts', exact: true })).toHaveCount(1);
		const search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
		await search.fill('openai/gpt-6-luna');
		await expect(catalog.locator('.ash-models-settings-model-row')).toHaveCount(1);
		const toggle = catalog.getByRole('switch', { name: 'Show Luna 6 in model picker', exact: true });
		const before = await toggle.isChecked();
		await toggle.press('Space');
		await expect(toggle).toBeChecked({ checked: !before });
		await expect(toggle).toBeFocused();
		await search.fill('');
		for (const theme of ['Ash Dark', 'Ash High Contrast Dark', 'Ash High Contrast Light', 'Ash Light']) {
			await page.keyboard.press('Escape');
			await workbench.quickaccess.runCommand('workbench.action.selectTheme');
			await workbench.quickaccess.search(theme); await workbench.quickaccess.input.press('Enter');
			await commands.runCommand('workbench.action.chat.manage');
			await expect(modelCard.getByRole('heading', { name: 'Model list', exact: true })).toBeVisible();
			const widths = await Promise.all([modelCard, subscriptions, api].map(card => card.evaluate(element => element.getBoundingClientRect().width)));
			expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
			await expect(subscriptions.locator('.ash-settings-tree-group-title')).toContainText('Subscriptions');
			await expect(api.locator('.ash-settings-tree-group-title')).toContainText('API keys');
		}
		await test.info().attach(`models-three-cards-${host}`, { body: await page.screenshot(), contentType: 'image/png' });
	});
}

test('Models Settings saves enabled choices, preserves keyboard focus and restores Chinese help', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench, restartWorkbench }) => {
	let page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('models');
	const names = settings.locator('.ash-models-settings-model-copy > span');
	await expect(names).toContainText(representativeModelNames);
	const gemini = settings.getByRole('switch', { name: 'Show Gemini 3.8 Flash in model picker', exact: true });
	await gemini.focus();
	await gemini.press('Space');
	await expect(gemini).toBeChecked();
	await expect(gemini).not.toHaveAttribute('aria-busy', 'true');
	await expect(gemini).toBeFocused();
	const search = settings.getByRole('combobox', { name: 'Search models', exact: true });
	await search.fill('Gemini');
	const originalSearchOrder = await names.allTextContents();
	await search.focus();
	await search.press('Alt+F2');
	const accessible = page.getByRole('dialog', { name: 'Accessible View', exact: true });
	const accessibleContent = await accessible.getByRole('textbox').inputValue();
	for (const name of originalSearchOrder) { expect(accessibleContent).toContain(name); }
	expect(accessibleContent).toContain('Enabled');
	await accessible.getByRole('button', { name: 'Close', exact: true }).click();
	await workbench.settingsEditor.selectGroup('application');
	await workbench.settingsEditor.selectCategory('display-language');
	await settings.getByRole('combobox', { name: 'Interface language', exact: true }).click();
	await page.getByRole('option', { name: '简体中文', exact: true }).click();
	({ workbench } = await restartWorkbench());
	page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const chineseSettings = page.locator('.ash-settings-editor');
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('models');
	const chineseSearch = chineseSettings.getByRole('combobox', { name: '搜索模型', exact: true });
	await expect(chineseSettings.getByRole('switch', { name: '在模型选择器中显示Gemini 3.8 Flash', exact: true })).toBeChecked();
	await chineseSearch.focus();
	await chineseSearch.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/已开启的模型排在前面；已开启和未开启的模型分别保持目录原序/);
	await page.keyboard.press('Escape');
});

test('Models Settings offers provider creation with compact fields and keyboard navigation', async ({ workbench, target }) => {
	const page = workbench.page;
	await workbench.settingsEditor.openUserSettingsUI();
	const settings = page.getByRole('dialog', { name: 'Ash Settings' });
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('models');
	const add = settings.getByRole('button', { name: 'New provider', exact: true });
	await expect(add).toBeVisible();
	const search = settings.getByRole('combobox', { name: 'Search models', exact: true });
	await expect(search).toBeVisible();
	await search.focus();
	await search.press('Alt+F1');
	const searchHelp = page.getByRole('dialog', { name: 'Accessibility Help' });
	await expect(searchHelp.getByRole('textbox')).toHaveValue(/enabled models appear first[\s\S]*Search matches names and IDs/);
	await searchHelp.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(search).toBeFocused();
	const heading = settings.getByRole('heading', { name: /API keys/ });
	await expect(heading).toBeVisible();
	await add.focus();
	await add.press('Enter');
	const card = settings.locator('[data-settings-tree-item-id^="models.providers.custom-"]').first();
	const name = card.getByRole('textbox', { name: 'Provider name', exact: true });
	await expect(name).toBeFocused();
	await name.fill('Keyboard gateway');
	await name.press('Tab');
	await expect(card.getByRole('textbox', { name: 'Base URL', exact: true })).toBeFocused();
	await page.keyboard.press('Tab');
	if (target.appServerMode === 'required') {
		await expect(card.locator('input[type="password"]')).toBeFocused();
		await page.keyboard.press('Tab');
	} else {
		await expect(card.locator('input[type="password"]')).toBeDisabled();
	}
	await expect(card.getByRole('combobox', { name: 'API format' })).toBeFocused();
	await card.getByRole('button', { name: 'Add model' }).click();
	const model = card.getByRole('textbox', { name: 'Model ID', exact: true });
	await expect(model).toBeFocused();
	await expect(card.getByRole('switch', { name: '1M context' })).toBeVisible();
	const context = card.getByRole('switch', { name: '1M context' });
	await context.locator('..').locator('.ash-switch-track').click();
	await expect(context).toBeChecked();
	await context.press('Space');
	await expect(context).not.toBeChecked();
	await expect(card.getByRole('button', { name: 'Test models', exact: true })).toBeVisible();
	await expect(card.getByRole('spinbutton', { name: 'Context window (tokens)' })).toBeVisible();
	await expect(settings.getByRole('button', { name: /Save API key|Remove API key/ })).toHaveCount(0);
	const bounds = await card.boundingBox();
	const nameBounds = await name.boundingBox();
	expect(bounds).not.toBeNull();
	expect(nameBounds!.x + nameBounds!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
	await model.press('Alt+F1');
	const help = page.getByRole('dialog', { name: 'Accessibility Help' });
	await expect(help.getByRole('textbox')).toHaveValue(/API keys save when the field loses focus/);
	await help.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(model).toBeFocused();
});

test('Models Settings saves custom model IDs and keys and tests the configured endpoint', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench }) => {
	const requests: { path: string; model?: string; key: string | undefined; }[] = [];
	let rejectDiscovery = false;
	const server = createServer(async (request, response) => {
		if (request.method === 'GET') {
			requests.push({ path: request.url!, key: request.headers.authorization });
			response.writeHead(rejectDiscovery ? 503 : 200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ data: [{ id: 'private-model' }, { id: 'rejected-model' }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; };
		requests.push({ path: request.url!, model: body.model, key: request.headers.authorization });
		if (body.model === 'rejected-model') { response.writeHead(403); response.end(); return; }
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		response.end('data: {"id":"probe","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"id":"probe","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Test endpoint has no port');
		const page = workbench.page;
		await workbench.settingsEditor.openUserSettingsUI();
		const settings = page.getByRole('dialog', { name: 'Ash Settings' });
		await workbench.settingsEditor.selectGroup('agents');
		await workbench.settingsEditor.selectCategory('models');
		const rows = settings.locator('.ash-models-settings-model-row');
		const search = settings.getByRole('combobox', { name: 'Search models', exact: true });
		const builtins = settings.locator('[data-settings-tree-item-id^="models.providers."]:not([data-settings-tree-item-id^="models.providers.custom-"]):has(input[type="password"]) .ash-settings-card-title');
		await expect(builtins).not.toContainText(['OpenAI-compatible']);
		await settings.getByRole('button', { name: 'New provider', exact: true }).click();
		const card = settings.locator('[data-settings-tree-item-id^="models.providers.custom-"]').first();
		await card.getByRole('textbox', { name: 'Provider name', exact: true }).fill('Local test gateway');
		const url = card.getByRole('textbox', { name: 'Base URL', exact: true });
		await url.fill(`http://127.0.0.1:${address.port}/v1`);
		await url.press('Tab');
		const key = card.locator('input[type="password"]');
		await key.fill('isolated-test-key');
		await key.press('Tab');
		await expect(key).toHaveValue('••••••••');
		await card.getByRole('combobox', { name: 'API format' }).click();
		await page.getByRole('option', { name: 'chat completion', exact: true }).click();
		await search.fill('private-model');
		const enabled = rows.getByRole('switch', { name: 'Show private-model in model picker', exact: true });
		await expect(enabled).toBeChecked();
		expect(requests.filter(request => request.model)).toHaveLength(0);
		await enabled.focus();
		await enabled.press('Space');
		await expect(enabled).not.toBeChecked();
		await search.fill('');
		const testModels = card.getByRole('button', { name: 'Test models', exact: true });
		await testModels.click();
		const table = card.getByRole('table', { name: 'Provider models' });
		const privateRow = table.locator('tr[data-row-id="private-model"]');
		const rejectedRow = table.locator('tr[data-row-id="rejected-model"]');
		await expect(privateRow.locator('.ash-settings-table-status')).toHaveClass(/is-success/);
		await expect(rejectedRow).toContainText('Model test failed');
		await expect(card.getByRole('status')).toContainText('1 of 2 models passed');
		await expect(page.locator('.ash-notification', { hasText: '1 of 2 models passed' })).toBeVisible();
		await search.fill('rejected-model');
		await expect(rows.getByRole('switch')).toBeChecked();
		await search.fill('private-model');
		await expect(enabled).not.toBeChecked();
		await enabled.click();
		await expect(enabled).toBeChecked();
		await search.fill('');
		expect(requests.filter(request => request.model).map(request => request.model)).toEqual(['private-model', 'rejected-model']);
		for (const [theme, id] of [['Ash High Contrast Dark', 'ash-high-contrast-dark'], ['Ash High Contrast Light', 'ash-high-contrast-light']]) {
			await workbench.quickaccess.runCommand('workbench.action.selectTheme');
			const themeSearch = page.locator('.ash-quick-pick').getByRole('combobox');
			await themeSearch.fill(theme);
			await themeSearch.press('Enter');
			await expect(page.locator('#app')).toHaveAttribute('data-color-theme', id);
			const statusStyles = await table.locator('.ash-settings-table-status').evaluateAll(elements => elements.map(element => {
				const dot = getComputedStyle(element, '::before');
				return { color: dot.backgroundColor, border: dot.borderStyle, width: parseFloat(dot.width) };
			}));
			expect(statusStyles[0]!.color).not.toBe(statusStyles[1]!.color);
			for (const style of statusStyles) {
				expect(style.border).toBe('solid');
				expect(style.width).toBeGreaterThan(0);
			}
			await card.getByRole('button', { name: 'Refresh models', exact: true }).focus();
			await page.keyboard.press('Tab');
			const addModel = card.getByRole('button', { name: 'Add model', exact: true });
			await expect(addModel).toBeFocused();
			await expect(addModel).toHaveCSS('outline-style', 'solid');
			const tableBounds = await table.boundingBox();
			const cardBounds = await card.boundingBox();
			expect(tableBounds!.x + tableBounds!.width).toBeLessThanOrEqual(cardBounds!.x + cardBounds!.width);
		}

		const discoveries = () => requests.filter(request => request.path === '/v1/models').length;
		const beforeRetest = discoveries();
		await testModels.click();
		await expect(testModels).toBeEnabled();
		expect(discoveries()).toBe(beforeRetest);
		await card.getByRole('button', { name: 'Refresh models', exact: true }).click();
		await expect(card.getByRole('status')).toContainText('2 models loaded');
		await expect(enabled).toBeChecked();
		await card.getByRole('button', { name: 'Edit context for private-model', exact: true }).click();
		const context = card.getByRole('switch', { name: '1M context', exact: true });
		await context.focus();
		await context.press('Space');
		await card.getByRole('button', { name: 'Save model', exact: true }).click();
		await expect(privateRow).toContainText('1,000,000 tokens');
		await expect(card.getByRole('button', { name: 'Delete model private-model', exact: true })).toBeVisible();
		await card.getByRole('button', { name: 'Add model', exact: true }).click();
		await card.getByRole('textbox', { name: 'Model ID', exact: true }).fill('manual-model');
		await card.getByRole('textbox', { name: 'Upstream Model ID (optional)', exact: true }).fill('private-model');
		await card.getByRole('spinbutton', { name: 'Context window (tokens)', exact: true }).fill('128000');
		await card.getByRole('button', { name: 'Save model', exact: true }).click();
		const manualRow = table.locator('tr[data-row-id="manual-model"]');
		await expect(manualRow).toContainText('128,000 tokens');
		await expect(manualRow.getByRole('switch')).toHaveCount(0);
		const beforeMappedTest = requests.length;
		await testModels.click();
		await expect(card.getByRole('status')).toContainText('2 of 3 models passed');
		expect(requests.slice(beforeMappedTest).map(request => request.model)).toEqual(['private-model', 'rejected-model', 'private-model']);
		rejectDiscovery = true;
		await card.getByRole('button', { name: 'Refresh models', exact: true }).click();
		await expect(card.getByRole('status')).toContainText('Could not update Local test gateway');
		await expect(table.locator('tbody tr')).toHaveCount(3);
		await expect(page.locator('.ash-notification', { hasText: 'Could not update Local test gateway' })).toBeVisible();
		rejectDiscovery = false;
		await settings.locator('.ash-modal-editor-close').click();
		await expect(settings).not.toBeVisible();
		await workbench.settingsEditor.openUserSettingsUI();
		await workbench.settingsEditor.selectGroup('agents');
		await workbench.settingsEditor.selectCategory('models');
		await search.fill('private-model');
		await expect(rows.getByRole('switch')).toBeChecked();
		await search.fill('');
		await expect(card.getByRole('textbox', { name: 'Provider name', exact: true })).toHaveValue('Local test gateway');
		await expect(key).toHaveValue('••••••••');
		await card.getByText('Custom model declarations', { exact: true }).click();
		await expect(enabled).toBeChecked();
		await expect(privateRow).toContainText('1,000,000 tokens');
		await expect(manualRow).toContainText('128,000 tokens');
		await card.getByRole('button', { name: 'Edit context for manual-model', exact: true }).click();
		await expect(card.getByRole('textbox', { name: 'Upstream Model ID (optional)', exact: true })).toHaveValue('private-model');
		await card.getByRole('button', { name: 'Cancel', exact: true }).click();
		await card.getByRole('button', { name: 'Delete model manual-model', exact: true }).click();
		await expect(manualRow).toHaveCount(0);
		await card.getByRole('button', { name: 'Delete model private-model', exact: true }).click();
		await expect(privateRow).toHaveCount(1);
		await expect(enabled).toBeChecked();
		await expect(card.getByRole('button', { name: 'Delete model private-model', exact: true })).toHaveCount(0);
		await key.fill('');
		await key.press('Tab');
		await expect(key).toHaveValue('');
		await testModels.click();
		await expect(testModels).toBeEnabled();
		expect(requests.filter(request => request.model).at(-2)?.key).toBeUndefined();
	} finally {
		await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
	}
});


test('Model descriptions retain provider copy after restarting in Chinese', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench, restartWorkbench }) => {
	const openModelCard = async (chinese: boolean): Promise<void> => {
		const page = workbench.page;
		if (!await page.locator('.ash-chat-view-pane').isVisible()) {
			await workbench.quickaccess.runCommand('workbench.action.toggleAuxiliaryBar');
		}
		await page.locator('.ash-chat-view-pane .ash-chat-input-model-action').press('ArrowDown');
		const picker = page.locator('.ash-chat-model-picker');
		const automatic = picker.getByRole('switch', { name: chinese ? '自动' : 'Auto', exact: true });
		if (await automatic.isChecked()) { await automatic.press('Space'); }
		const search = picker.getByRole('combobox');
		await search.fill('Sol 6.1');
		await search.press('ArrowRight');
		const card = picker.getByRole('region', { name: 'Sol 6.1', exact: true });
		await expect(card).toBeFocused();
		await expect(card).toHaveText('Latest workhorse model for coding and everyday work.');
		await expect(card.getByRole('switch')).toHaveCount(0);
		await card.press('Escape');
	};
	await openModelCard(false);
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('application');
	await workbench.settingsEditor.selectCategory('display-language');
	const settings = workbench.page.getByRole('dialog', { name: 'Ash Settings' });
	await settings.getByRole('combobox', { name: 'Interface language', exact: true }).click();
	await workbench.page.getByRole('option', { name: '简体中文', exact: true }).click();
	({ workbench } = await restartWorkbench());
	await openModelCard(true);
});


for (const host of ['Workbench', 'Sessions']) {
	test(`${host} model command preserves raw filters and visibility choices survive Desktop restart`, { tag: ['@electron-app-server'] }, async ({ workbench, target, runningApplication }) => {
		await workbench.quickaccess.runCommand('workbench.action.openGlobalKeybindingsFile');
		const editor = workbench.editors.groupAt(0).editor.input;
		await editor.press('ControlOrMeta+A');
		await editor.evaluate((element, source) => {
			const clipboardData = new DataTransfer();
			clipboardData.setData('text/plain', source);
			element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
		}, JSON.stringify([{ key: 'ctrl+alt+y', command: 'workbench.action.chat.manage', args: '@provider:openai @capability:vision' }]));
		await editor.press('ControlOrMeta+S');
		await expect(workbench.editors.groupAt(0).tabs.filter({ hasText: 'Keyboard Shortcuts (JSON)' }).locator('..')).not.toHaveAttribute('data-state', /dirty|conflict/u);
		let page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await (host === 'Workbench' ? page.getByRole('button', { name: 'Manage', exact: true }) : page.locator('.ash-sessions-activity-bottom button').last()).focus();
		await page.keyboard.press('Control+Alt+Y');
		let settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		await expect(settings).toBeVisible();
		let catalog = settings.locator('.ash-chat-models-catalog');
		let search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
		await expect(search).toHaveValue('@provider:openai @capability:vision');
		await expect(search).toBeFocused();
		await expect(settings.getByRole('searchbox', { name: 'Search settings', exact: true })).toHaveValue('');
		await search.fill('@pro');
		await search.press('ArrowDown');
		await expect(search).toHaveAttribute('aria-activedescendant', /model-search-/);
		await search.press('Escape');
		await expect(search).toHaveValue('@pro');
		await search.fill('@provider:openai');
		await expect(catalog.locator('.ash-chat-models-provider')).toHaveCount(1);
		const rows = catalog.locator('.ash-models-settings-model-row');
		await expect(rows.nth(2)).toBeVisible();
		const chosen = await rows.locator('.ash-models-settings-model-copy > span').allTextContents();
		const names = chosen.slice(-2);
		await expect(catalog.getByRole('checkbox')).toHaveCount(0);
		for (const name of names) {
			const toggle = catalog.getByRole('switch', { name: `Show ${name} in model picker`, exact: true });
			await toggle.press('Space');
			await expect(toggle).toBeChecked();
			await expect(toggle).not.toHaveAttribute('aria-busy', 'true');
		}
		await expect.poll(async () => {
			const settings = JSON.parse((await readUserSettings(page)).content);
			return settings['models.hidden']?.filter((entry: { provider: string; model: string; visible?: boolean; }) => entry.provider === 'openai' && entry.visible === true).length;
		}).toBe(2);
		await expect(catalog.getByRole('button', { name: /^(Pin|Unpin) / })).toHaveCount(0);
		await test.info().attach(`models-visibility-${host}`, { body: await page.screenshot(), contentType: 'image/png' });
		({ workbench } = await runningApplication.reload('quit'));
		page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await (host === 'Workbench' ? page.getByRole('button', { name: 'Manage', exact: true }) : page.locator('.ash-sessions-activity-bottom button').last()).focus();
		await page.keyboard.press('Control+Alt+Y');
		settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		catalog = settings.locator('.ash-chat-models-catalog');
		search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
		await expect(search).toHaveValue('@provider:openai @capability:vision');
		await search.fill('@provider:openai');
		for (const name of names) {
			await expect(catalog.getByRole('switch', { name: `Show ${name} in model picker`, exact: true })).toBeChecked();
		}
		await expect(catalog.getByRole('checkbox')).toHaveCount(0);
		await search.fill('');
		await search.press('Escape');
		await expect(settings).toBeHidden();
		if (host === 'Sessions') { await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click(); }
		if (host === 'Workbench' && !await page.locator('.ash-chat-view-pane').isVisible()) { await workbench.quickaccess.runCommand('workbench.action.toggleAuxiliaryBar'); }
		const modelTrigger = page.locator('.ash-chat-input-model-action:visible').first();
		await expect(modelTrigger).toBeVisible();
		await modelTrigger.press('ArrowDown');
		const picker = page.locator('.ash-chat-model-picker');
		await expect(picker).toBeVisible();
		const automatic = picker.getByRole('switch', { name: 'Auto', exact: true });
		await expect(automatic).toBeVisible();
		if (await automatic.isChecked()) { await automatic.press('Space'); }
		await expect(picker.getByRole('tab', { includeHidden: true })).toHaveCount(0);
		await expect(picker.getByRole('menuitemradio').first()).toHaveAccessibleName(chosen[0]);
		for (const name of names) { await expect(picker.getByRole('menuitemradio', { name, exact: true })).toBeVisible(); }
	});
}

for (const host of ['Workbench', 'Sessions']) {
	test(`${host} Models management keeps rows concise and exposes full source and pricing details`, { tag: ['@electron-app-server'] }, async ({ workbench, target }) => {
		const page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await new QuickAccess(page).runCommand('workbench.action.chat.manage');
		const settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		const catalog = settings.locator('.ash-chat-models-catalog');
		await expect(catalog.locator('.ash-models-settings-model-row').first()).toBeVisible();
		await expect(catalog.locator('.ash-models-settings-model-row').filter({ hasText: /Tools|Image input|Agent mode/ })).toHaveCount(0);
		await test.info().attach(`models-overview-${host}`, { body: await page.screenshot({ path: test.info().outputPath(`models-overview-${host}.png`) }), contentType: 'image/png' });
		const search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
		await search.fill('@capability:tools');
		const toolModel = catalog.locator('.ash-models-settings-model-row').filter({ has: page.getByRole('switch', { name: 'Show Sol 6.1 in model picker', exact: true }) });
		await expect(toolModel).toBeVisible();
		await expect(toolModel).not.toContainText(/Tools|Image input|Agent mode/);
		await search.fill('@capability:agent');
		await expect(catalog.locator('.ash-models-settings-model-copy > span')).toHaveText(['Muse Spark 1.3']);
		await expect(catalog.locator('.ash-models-settings-model-row')).not.toContainText('Agent mode');
		await search.fill('openai/gpt-5.6-terra');
		await expect(catalog.locator('.ash-models-settings-model-metadata')).toHaveCount(0);
		const modelRow = catalog.locator('.ash-models-settings-model-row');
		await expect(modelRow).not.toContainText(/Tools|Image input|Agent mode|Unknown|Reference prices|Tier:|Source:/);
		const catalogBounds = await catalog.boundingBox();
		const rowBounds = await modelRow.boundingBox();
		expect(rowBounds!.x + rowBounds!.width).toBeLessThanOrEqual(catalogBounds!.x + catalogBounds!.width);
		expect(await modelRow.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

		const modelSwitch = catalog.getByRole('switch', { name: 'Show Terra 5.6 in model picker', exact: true });
		await modelSwitch.focus();
		const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
		await modelSwitch.press(`${modifier}+k`);
		await modelSwitch.press(`${modifier}+i`);
		const hover = page.getByRole('tooltip');
		await expect(hover).toContainText('Tools: Supported; Agent mode: Unknown');
		await expect(hover).toContainText('Image input');
		await expect(hover).toContainText('provider: openai; connection: openai');
		await expect(hover).toContainText('Reference prices (USD per 1M tokens)');
		await expect(hover).toContainText('Tier: default; region: global');
		await expect(hover).toContainText('accelerated-public-2026-09-04');
		await page.keyboard.press('Escape');
		await expect(modelSwitch).toBeFocused();
		await search.focus();
		await search.press('Alt+F2');
		const accessible = page.getByRole('dialog', { name: 'Accessible View', exact: true });
		await expect(accessible.getByRole('textbox')).toHaveValue(/Reference prices[\s\S]*accelerated-public-2026-09-04/);
		await expect(accessible.getByRole('textbox')).toHaveValue(/https:\/\/developers\.openai\.com\/api\/docs\/pricing/);
		await accessible.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(search).toBeFocused();
		await test.info().attach(`models-metadata-${host}`, { body: await page.screenshot({ path: test.info().outputPath(`models-metadata-${host}.png`) }), contentType: 'image/png' });
	});
}

for (const host of ['Workbench', 'Sessions']) {
	test(`${host} Models management configures supported options and keeps keyboard controls and filters`, { tag: ['@electron-app-server'] }, async ({ workbench, target }) => {
		const page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await new QuickAccess(page).runCommand('workbench.action.chat.manage');
		const settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		const catalog = settings.locator('.ash-chat-models-catalog');
		const search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
		await search.fill('kimi/kimi-k3');
		const ordinary = catalog.locator('.ash-models-settings-model-row');
		await expect(ordinary).toHaveCount(1);
		await expect(ordinary.getByRole('button')).toHaveCount(0);
		const ordinarySwitch = ordinary.getByRole('switch');
		const wasVisible = await ordinarySwitch.isChecked();
		await ordinarySwitch.press('Space');
		await expect(ordinarySwitch).toBeChecked({ checked: !wasVisible });
		await expect(ordinarySwitch).toBeFocused();
		await ordinarySwitch.press('Space');
		await expect(ordinarySwitch).toBeChecked({ checked: wasVisible });
		await search.fill('@provider:openai');
		await expect(catalog.getByRole('checkbox')).toHaveCount(0);
		await expect(catalog.locator('.ash-chat-models-selection-actions')).toHaveCount(0);
		const primary = catalog.getByRole('switch', { name: 'Show Sol 6.1 in model picker', exact: true });
		const other = catalog.getByRole('switch', { name: 'Show Luna 6 in model picker', exact: true });
		const otherVisible = await other.isChecked();
		await primary.press('Space');
		await expect(primary).not.toBeChecked();
		await expect(primary).toBeEnabled();
		await expect(primary).toBeFocused();
		await expect(other).toBeChecked({ checked: otherVisible });
		await primary.press('Space');
		await expect(primary).toBeChecked();
		await expect(primary).not.toHaveAttribute('aria-busy', 'true');
		await expect(primary).toBeFocused();
		await search.fill('openai/gpt-6.1-sol');
		const modelSwitch = catalog.getByRole('switch', { name: 'Show Sol 6.1 in model picker', exact: true });
		const visible = await modelSwitch.isChecked();
		await search.fill('openai/gpt-6.1-sol @capability:vision');
		await expect(search).toHaveValue('openai/gpt-6.1-sol @capability:vision');
		await expect(modelSwitch).toBeChecked({ checked: visible });
		await expect(search).toBeFocused();
		await expect(catalog.getByRole('combobox', { name: /^Speed for / })).toHaveCount(0);
		const context = catalog.getByRole('button', { name: 'Context size for Sol 6.1', exact: true });
		const originalContext = await context.getAttribute('aria-pressed');
		await context.click();
		await expect(context).toHaveAttribute('aria-pressed', originalContext === 'true' ? 'false' : 'true');
		await expect(context).toBeEnabled();
		await expect(page.getByRole('option')).toHaveCount(0);
		await expect(context).toBeFocused();
		const selectedContext = await context.getAttribute('aria-description');
		await search.fill('openai/gpt-6-luna');
		await search.fill('openai/gpt-6.1-sol');
		await expect(catalog.getByRole('combobox', { name: /^Speed for / })).toHaveCount(0);
		await expect(context).toHaveAttribute('aria-description', selectedContext!);
		await context.press('Space');
		await expect(context).toHaveAttribute('aria-pressed', originalContext!);
		await expect(context).toBeEnabled();
		await expect(modelSwitch).toBeChecked({ checked: visible });
		await search.fill('openai/gpt-6-astra');
		const otherContext = catalog.locator('.ash-model-context-button');
		await expect(otherContext).toHaveCount(1);
		await expect(catalog.locator('.ash-select-box')).toHaveCount(0);
		const otherContextState = await otherContext.getAttribute('aria-pressed');
		const otherContextBudget = await otherContext.getAttribute('aria-description');
		await otherContext.press('Enter');
		await expect(otherContext).toHaveAttribute('aria-pressed', otherContextState === 'true' ? 'false' : 'true');
		await expect(otherContext).not.toHaveAttribute('aria-description', otherContextBudget!);
		await expect(otherContext).toBeEnabled();
		await expect(otherContext).toBeFocused();
		await otherContext.press('Space');
		await expect(otherContext).toHaveAttribute('aria-pressed', otherContextState!);
		await expect(otherContext).toHaveAttribute('aria-description', otherContextBudget!);
		await expect(otherContext).toBeEnabled();
		await expect(page.getByRole('option')).toHaveCount(0);
		await settings.getByLabel('API key for OpenAI', { exact: true }).focus();
		await expect(settings.getByLabel('API key for OpenAI', { exact: true })).toBeFocused();
	});

	test(`${host} Models management retains failed provider catalogs and reveals the matching custom model`, { tag: ['@electron-app-server'] }, async ({ workbench, target }) => {
		let failDiscovery = false;
		const server = createServer((request, response) => {
			if (request.method === 'POST' && request.url === '/v1/responses') {
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				response.end('data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n');
				return;
			}
			if (request.url !== '/v1/models') { response.writeHead(404); response.end(); return; }
			response.writeHead(failDiscovery ? 503 : 200, { 'content-type': 'application/json' });
			response.end(JSON.stringify(failDiscovery ? { error: { message: 'private-fixture-diagnostic' } } : { data: [{ id: 'managed-fixture' }] }));
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		try {
			const address = server.address();
			if (!address || typeof address === 'string') { throw new Error('Fixture has no port'); }
			const page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
			await new QuickAccess(page).runCommand('workbench.action.chat.manage');
			const settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
			const tabs = page.getByRole('tablist', { name: 'Model providers', exact: true });
			const providerName = 'Managed fixture';
			const baseUrl = `http://127.0.0.1:${address.port}/v1`;
			const card = settings.locator('[data-settings-tree-item-id^="models.providers.custom-"]').first();
			if (host === 'Sessions') {
				await expect(tabs).toHaveCount(0);
				await page.getByRole('button', { name: 'API Keys', exact: true }).click();
				await settings.getByRole('button', { name: 'New provider', exact: true }).click();
				const custom = page.getByRole('menuitem', { name: 'Custom', exact: true });
				await expect(custom).toBeVisible();
				await test.info().attach('Provider menu', { body: await page.screenshot({ path: test.info().outputPath('provider-menu.png') }), contentType: 'image/png' });
				await page.getByRole('menuitem', { name: 'OpenAI', exact: true }).click();
				await expect(settings.locator('[data-settings-tree-item-id="api-keys.key.openai"] input[type="password"]')).toBeFocused();
				await page.getByRole('button', { name: 'Models', exact: true }).click();
				await page.getByRole('button', { name: 'API Keys', exact: true }).click();
				await expect(settings.locator('[data-settings-tree-item-id="api-keys.key.openai"]')).toHaveCount(0);
				await settings.getByRole('button', { name: 'New provider', exact: true }).click();
				await custom.click();
				const form = page.getByRole('dialog', { name: 'New provider', exact: true });
				await form.getByRole('textbox', { name: 'Base URL', exact: true }).fill(baseUrl);
				const format = form.getByRole('combobox', { name: 'API format', exact: true });
				await expect(format).toHaveText('responses');
				await format.click();
				await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['responses', 'chat completion', 'messages']);
				await test.info().attach('Custom provider', { body: await page.screenshot({ path: test.info().outputPath('provider-form.png') }), contentType: 'image/png' });
				await page.keyboard.press('Escape');
				await form.locator('input[type="password"]').fill('synthetic-fixture-key');
				await form.getByRole('button', { name: 'Save', exact: true }).click();
				await expect(settings.locator('[data-settings-tree-item-id^="api-keys.key.custom-"] input[type="password"]')).toHaveValue('••••••••');
			} else {
				await settings.getByRole('button', { name: 'New provider', exact: true }).click();
				await card.getByRole('textbox', { name: 'Provider name', exact: true }).fill(providerName);
				const url = card.getByRole('textbox', { name: 'Base URL', exact: true });
				await url.fill(baseUrl);
				await url.press('Tab');
				const key = card.locator('input[type="password"]');
				await key.fill('synthetic-fixture-key');
				await key.press('Tab');
				await expect(key).toHaveValue('••••••••');
			}
			await card.getByRole('button', { name: 'Add model', exact: true }).click();
			await card.getByRole('textbox', { name: 'Model ID', exact: true }).fill('managed-fixture');
			await card.getByRole('spinbutton', { name: 'Context window (tokens)', exact: true }).fill('128000');
			await card.getByRole('button', { name: 'Save model', exact: true }).click();
			await card.getByRole('button', { name: 'Refresh models', exact: true }).click();
			await expect(card.getByRole('status')).toContainText(/model/);
			const catalog = settings.locator('.ash-chat-models-catalog');
			const search = catalog.getByRole('combobox', { name: 'Search models', exact: true });
			const toggle = catalog.getByRole('switch', { name: 'Show managed-fixture in model picker', exact: true });
			if (host === 'Sessions') await page.getByRole('button', { name: 'Models', exact: true }).click();
			else await search.fill('@provider:"Managed fixture"');
			await expect(toggle).toBeChecked();
			if (host === 'Sessions') await page.getByRole('button', { name: 'API Keys', exact: true }).click();
			else await search.fill('');
			await card.getByRole('button', { name: 'Test models', exact: true }).click();
			await expect(card.getByRole('status')).toContainText('1 of 1 models passed');
			failDiscovery = true;
			await card.getByRole('button', { name: 'Refresh models', exact: true }).click();
			await expect(card.getByRole('status')).toContainText(/retained|failed|unavailable|rejected/i);
			await expect(card).not.toContainText('private-fixture-diagnostic');
			await test.info().attach(`models-provider-failure-${host}`, { body: await page.screenshot({ path: test.info().outputPath(`models-provider-failure-${host}.png`) }), contentType: 'image/png' });
			if (host === 'Sessions') await page.getByRole('button', { name: 'Models', exact: true }).click();
			else await search.fill('@provider:"Managed fixture"');
			await expect(toggle).toBeVisible();
			await expect(catalog).not.toContainText('private-fixture-diagnostic');
			if (host === 'Sessions') await page.getByRole('button', { name: 'API Keys', exact: true }).click();
			failDiscovery = false;
			await card.getByRole('button', { name: 'Refresh models', exact: true }).click();
			await expect(card.getByRole('status')).not.toContainText(/failed|unavailable|rejected/i);
			if (host === 'Workbench') await catalog.getByRole('button', { name: 'Configure model', exact: true }).click();
			else await card.getByRole('button', { name: 'Edit context for managed-fixture', exact: true }).click();
			await expect(card.getByRole('spinbutton', { name: 'Context window (tokens)', exact: true })).toBeFocused();
			await expect(card.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveValue('managed-fixture');
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	});
}

for (const host of ['Workbench', 'Sessions']) {
	test(`${host} Chat Input restores its last model and Auto for new chats after Desktop restart`, { tag: ['@electron-app-server'] }, async ({ workbench, target, runningApplication }) => {
		let page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		const openCode = async (): Promise<void> => {
			if (host === 'Sessions') { await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click(); }
			else if (!await page.locator('.ash-chat-view-pane').isVisible()) { await new QuickAccess(page).runCommand('workbench.action.toggleAuxiliaryBar'); }
		};
		const composer = (): Locator => page.locator(host === 'Workbench' ? '.ash-chat-view-pane .ash-chat:visible' : '.ash-sessions-chat-slot.active:visible .ash-chat');
		const trigger = (): Locator => composer().locator('.ash-chat-input-model-action');
		const newChat = async (): Promise<void> => {
			const previous = await composer().getAttribute('data-untitled-session-id');
			if (host === 'Sessions') { await page.locator('[data-action-id="sessions.newSession"] button').click(); }
			else { await new QuickAccess(page).runCommand('workbench.action.chat.newChat'); }
			await expect(composer()).toHaveAttribute('data-untitled-session-id', /.+/);
			await expect(composer()).not.toHaveAttribute('data-untitled-session-id', previous!);
		};
		await new QuickAccess(page).runCommand('workbench.action.chat.manage');
		const settings = page.getByRole(host === 'Workbench' ? 'dialog' : 'region', { name: host === 'Workbench' ? 'Ash Settings' : 'Settings', exact: true });
		await expect(settings.locator('.ash-chat-models-catalog')).toBeVisible();
		await expect(settings.getByRole('textbox', { name: 'Default chat model', exact: true })).toHaveCount(0);
		await expect(settings.locator('[data-settings-item-id="chat.defaultModel"]')).toHaveCount(0);
		const saved = await readUserSettings(page);
		await writeUserSettings(page, JSON.stringify({ ...JSON.parse(saved.content), 'chat.defaultModel': 'openai/gpt-6.1-sol' }), saved.revision);
		await test.info().attach(`models-without-default-${host}`, { body: await page.screenshot({ path: test.info().outputPath(`models-without-default-${host}.png`) }), contentType: 'image/png' });
		await settings.getByRole('combobox', { name: 'Search models', exact: true }).press('Escape');
		await expect(settings).toBeHidden();
		await openCode();
		await trigger().press('ArrowDown');
		let picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
		const automatic = picker.getByRole('switch', { name: 'Auto', exact: true });
		if (await automatic.isChecked()) { await automatic.press('Space'); }
		await picker.getByRole('menuitemradio', { name: 'Sonnet 5.5', exact: true }).click();
		await expect(trigger()).toHaveText('Sonnet 5.5');
		await newChat();
		await expect(trigger()).toHaveText('Sonnet 5.5');
		if (host === 'Sessions') { await page.close(); }
		({ workbench } = await runningApplication.reload('quit'));
		page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await openCode();
		await newChat();
		await expect(trigger()).toHaveText('Sonnet 5.5');
		await trigger().press('ArrowDown');
		picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
		await picker.getByRole('switch', { name: 'Auto', exact: true }).press('Space');
		await page.keyboard.press('Escape');
		await expect(trigger()).toHaveText('Auto');
		await newChat();
		await expect(trigger()).toHaveText('Auto');
		if (host === 'Sessions') { await page.close(); }
		({ workbench } = await runningApplication.reload('quit'));
		page = host === 'Workbench' ? workbench.page : await workbench.openAgentsWindow(target.kind);
		await openCode();
		await newChat();
		await expect(trigger()).toHaveText('Auto');
		if (host === 'Sessions') { await page.close(); }
	});
}

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exportArchive, zip } from '../../../automation/extensionRegistry.js';
import { expect, test } from '../../../automation/test.js';

const offline = process.env.ASH_DOCS_OFFLINE_PACKAGE;
test.skip(!offline || process.platform !== 'win32', 'Supply ASH_DOCS_OFFLINE_PACKAGE on Windows with the managed interpreters.');
test.use({
	electronUserSettings: { 'workbench.locale': 'zh-CN', 'screenshot.globalShortcut': false },
	backendFixture: async ({ testWorkspace }, use) => {
		const productServicesPath = join(testWorkspace.directory, 'offline-services.json');
		await writeFile(productServicesPath, JSON.stringify({ schemaVersion: 3, extensionSources: [] }));
		await use({ productServicesPath, prepareProfile: async () => { } });
	},
});

test('Docs offline archive installs with no remote catalog, survives restart and uninstalls', { tag: '@electron-app-server' }, async ({ application, workbench, target, reloadWorkbench }, testInfo) => {
	test.setTimeout(180_000);
	if (!('windows' in application) || !offline) throw new Error('Expected Electron and a Docs archive');
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	const installed = async () => Object.values(JSON.parse(await readFile(join(profile, 'extensions-manager', 'manager-state.json'), 'utf8')).installations);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	const root = page.locator('.ash-customize');
	await root.getByRole('button', { name: '添加', exact: true }).click();
	await page.getByRole('menuitem', { name: '导入插件或技能', exact: true }).click();
	const drop = root.getByRole('button', { name: /将文件或文件夹拖到此处/ });
	const error = root.locator('.ash-customize-import p.error');
	await drop.click();
	const [invalid] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: '选择文件…', exact: true }).click()]);
	await invalid.setFiles({
		name: 'docs-0.7.0-offline-preview.zip', mimeType: 'application/zip',
		buffer: zip(new Map([['README.md', Buffer.from('# Docs')]])),
	});
	await expect(error).toContainText('无法安装');
	expect(await installed()).toEqual([]);
	// Use the original disk File without serializing a 40 MiB byte array through Playwright.
	const input = await page.evaluateHandle(() => {
		const source = document.createElement('input');
		source.type = 'file';
		return source;
	});
	await input.setInputFiles(offline);
	await drop.evaluate((element, input) => {
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(input.files![0]!);
		element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
		element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
	}, input);
	await input.dispose();
	const details = root.locator('.ash-customize-resource-details');
	await expect(error.or(details)).toBeVisible({ timeout: 90_000 });
	if (await error.isVisible()) throw new Error(await error.innerText());
	await expect(details.getByRole('heading', { name: 'Docs', exact: true })).toBeVisible();
	await expect(details.getByText('0.7.0', { exact: true })).toBeVisible();
	await expect(details.getByText('离线包', { exact: true })).toBeVisible();
	await expect(details.locator('.extension-detail-icon img')).toBeVisible();
	await expect(details.locator('.extension-connector-name')).toHaveText('Microsoft Word', { timeout: 30000 });
	await expect(details.getByRole('button', { name: '连接 Microsoft Word…' })).toBeEnabled({ timeout: 30000 });
	expect(await installed()).toMatchObject([{
		state: 'installed', package: { id: 'ash.docs@ash', version: '0.7.0' },
		capabilities: ['connector', 'mcp', 'mcp', 'skill'].map(kind => ({ descriptor: { kind } })),
	}]);
	await page.screenshot({ path: testInfo.outputPath('docs-installed.png') });
	const exported = testInfo.outputPath('docs-exported.zip');
	await details.getByRole('button', { name: '更多操作', exact: true }).click();
	await exportArchive(application, page, exported, page.getByRole('menuitem', { name: '导出', exact: true }));
	await details.getByRole('tab', { name: '技能', exact: true }).click();
	await expect(details.getByRole('tabpanel', { name: '技能' }).getByRole('button', { name: 'docs', exact: true })).toBeVisible();
	const window = await application.browserWindow(page);
	await Promise.all([page.waitForEvent('close'), window.evaluate(window => window.close())]);
	const restarted = await reloadWorkbench('quit');
	const reopened = await restarted.workbench.openAgentsWindow(target.kind, 'chat');
	await reopened.locator('[data-action-id="sessions.open.customize"] button').click();
	const catalog = reopened.locator('.ash-customize');
	await catalog.getByRole('tab', { name: '我的', exact: true }).click();
	await catalog.locator('.ash-segmented-control').getByRole('button', { name: '插件', exact: true }).click();
	const docs = catalog.locator('.ash-customize-grid').getByRole('button', { name: 'Docs', exact: true });
	await docs.click();
	const panel = reopened.locator('.ash-customize-resource-details');
	await expect(panel.getByText('离线包', { exact: true })).toBeVisible();
	await expect(panel.getByRole('button', { name: '连接 Microsoft Word…' })).toBeEnabled({ timeout: 30000 });
	await panel.getByRole('button', { name: '更多操作', exact: true }).click();
	await reopened.getByRole('menuitem', { name: '卸载', exact: true }).click();
	await reopened.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
	await expect.poll(installed).toEqual([]);
	await catalog.getByRole('button', { name: '返回插件' }).click();
	await expect(docs).toHaveCount(0);
	await catalog.getByRole('button', { name: '添加', exact: true }).click();
	await reopened.getByRole('menuitem', { name: '导入插件', exact: true }).click();
	await reopened.getByRole('button', { name: /将文件或文件夹拖到此处/ }).click();
	const [picker] = await Promise.all([
		reopened.waitForEvent('filechooser'),
		reopened.getByRole('menuitem', { name: '选择文件…', exact: true }).click(),
	]);
	await picker.setFiles(exported);
	await expect(panel.getByRole('button', { name: '连接 Microsoft Word…' })).toBeEnabled({ timeout: 60000 });
	await expect(panel.getByText('离线包', { exact: true })).toBeVisible();
	await catalog.getByRole('button', { name: '返回插件' }).click();
	await expect(docs).toHaveCount(1);
});

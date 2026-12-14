import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SignedExtensionRegistry, zip } from '../../../automation/extensionRegistry.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_DOCS_DISTRIBUTION;
const trustedRoot = process.env.ASH_DOCS_TRUSTED_ROOT;
const wordFixture = process.env.ASH_DOCS_WORD_FIXTURE;
const wordVersion = '0.9.0';
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide the signed Word distribution and its trusted root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'docs-registry'), distribution, trustedRoot, 'ash.docs@ash', ['ash', 'marketplace']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
test.skip(!distribution || !trustedRoot, 'Set ASH_DOCS_DISTRIBUTION and ASH_DOCS_TRUSTED_ROOT to the signed Word release.');

test('Word permissions follow the installation from Discover to Yours', { tag: '@electron-app-server' }, async ({ target, workbench, backendFixture }, testInfo) => {
	test.setTimeout(120_000);
	test.skip(!!wordFixture, 'Uses the signed Word package with independent file and live tools.');
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	const root = page.locator('.ash-customize');
	await root.getByRole('tab', { name: '发现', exact: true }).click();
	await root.locator('.ash-segmented-control').getByRole('button', { name: '插件', exact: true }).click();
	const word = root.locator('.ash-customize-grid').getByRole('button', { name: 'Word', exact: true });
	await word.click();
	const details = root.locator('.ash-customize-resource-details:visible');
	const permissions = details.getByRole('tab', { name: '权限', exact: true });
	await expect(details.getByRole('tab', { name: '功能' })).toBeVisible();
	await expect(permissions).toHaveCount(0);
	await details.getByRole('button', { name: '安装', exact: true }).click();
	await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
	await expect.poll(() => registry.installations(), { timeout: 60_000 }).toMatchObject([{ package: { id: registry.packageId }, state: 'installed' }]);
	await expect(permissions).toBeVisible();
	await root.getByRole('button', { name: /^返回/ }).click();
	await word.click();
	await permissions.click();
	const file = details.locator('.plugin-tool-row').filter({ has: page.getByText('read_file', { exact: true }) });
	await expect(file).toBeVisible({ timeout: 30_000 });
	await expect(details.locator('.plugin-tool-name').filter({ hasText: /^document_provider$/ })).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('word-permissions-zh.png') });
	await file.locator('.plugin-tool-name').click();
	await expect(file.getByText('mcp_ash_word_read_file', { exact: true })).toBeVisible();
	await expect(file.getByText('输入参数', { exact: true })).toBeVisible();
	const deny = file.getByRole('button', { name: '禁用', exact: true });
	await deny.click();
	await expect(deny).toHaveAttribute('aria-pressed', 'true');
	await new QuickAccess(page).runCommand('ash.extensions.manageLocal');
	await word.click();
	await permissions.click();
	await expect(deny).toHaveAttribute('aria-pressed', 'true');
	await details.getByRole('button', { name: '更多操作', exact: true }).click();
	await page.getByRole('menuitem', { name: '卸载', exact: true }).click();
	await page.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
	await expect.poll(() => registry.installations()).toEqual([]);
	await expect(permissions).toHaveCount(0);
});

test('Signed Word installs independently of the built-in local file editor', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, backendFixture, testWorkspace, reloadWorkbench }) => {
	test.setTimeout(90000);
	test.skip(!!wordFixture, 'The application fixture uses the Word connector release.');
	if (!('windows' in application)) throw new Error('Expected Electron');
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	const root = page.locator('.ash-customize');
	await root.getByRole('tab', { name: '发现', exact: true }).click();
	await root.locator('.ash-segmented-control').getByRole('button', { name: '插件', exact: true }).click();
	const row = root.locator(`[data-resource-id="${registry.packageId}/${wordVersion}"]`);
	await expect(row.locator('.ash-customize-row-name')).toHaveText('Word');
	await expect(row.locator('img')).toBeVisible();
	await row.locator('.ash-customize-row-name').click();
	const card = root.getByRole('tabpanel', { name: '概览' }).locator('.extension-connector');
	await expect(card.locator('.extension-connector-name')).toHaveText('Microsoft Word');
	await card.locator('.extension-connector-tools summary').click();
	const tools = card.locator('.extension-connector-tools');
	await expect(tools.locator('summary')).toContainText('27');
	await expect(tools).toContainText('mcp_ash_word_read_file');
	await expect(tools).toContainText('mcp_ash_word_add_comment');
	await expect(tools).toContainText('mcp_ash_word_accept_revision');
	await expect(tools).not.toContainText('document_provider');
	await expect(card.locator('.extension-connector-account')).toHaveText('安装插件后才能连接。');
	await expect(card.getByRole('button', { name: '连接', exact: true })).toBeDisabled();
	await root.getByRole('tab', { name: '功能', exact: true }).click();
	const features = root.getByRole('tabpanel', { name: '功能', exact: true });
	await expect(features).toContainText('连接器：document-provider');
	await expect(features).toContainText('MCP：word-files — Word 文件编辑');
	await expect(features).toContainText('读取本地 DOCX 文件、新建文件或编辑副本');
	await expect(features).toContainText('MCP：word-live — Word 实时编辑');
	await expect(features).toContainText('读取和编辑 Windows 版 Microsoft Word 中打开的文档');
	await expect(features).toContainText('技能：word');
	await expect(features).not.toContainText('技能：markdown');
	await root.screenshot({ path: test.info().outputPath('word-features.png') });
	await root.getByRole('button', { name: '返回插件' }).click();
	await row.getByRole('button', { name: '安装 Word', exact: true }).click();
	await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
	await expect.poll(() => registry.installations(), { timeout: 45_000 }).toMatchObject([{ package: { id: registry.packageId, version: wordVersion }, state: 'installed' }]);
	const [installed] = await registry.installations();
	expect(installed.capabilities.map(capability => capability.descriptor.kind).sort()).toEqual(['connector', 'mcp', 'mcp', 'skill']);
	await expect(row.getByRole('button', { name: '安装 Word', exact: true })).toHaveCount(0);
	await new QuickAccess(page).runCommand('ash.extensions.manageLocal');
	await root.locator('.ash-customize-grid').getByRole('button', { name: 'Word', exact: true }).click();
	await expect(root.getByRole('heading', { name: 'Word', exact: true })).toBeVisible();
	await expect(root.getByRole('button', { name: '连接本地 Word 文档…', exact: true })).toHaveCount(0);
	const info = root.getByRole('complementary', { name: '其他信息' });
	await expect(info.getByText('许可证', { exact: true })).toHaveCount(0);
	await expect(info.getByRole('term').filter({ hasText: /^开发者$/ })).toBeVisible();
	await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
	await expect(info.getByText('ash.docs', { exact: true })).toBeVisible();
	await expect(info.getByText('扩展市场', { exact: true })).toBeVisible();
	await expect(info.getByText('2026-12-13', { exact: true })).toBeVisible();
	await expect(card.locator('.extension-connector-name')).toHaveText('Microsoft Word');
	await expect(card.locator('dt')).toHaveText(['状态']);
	await expect(card.locator('.extension-connector-account')).toHaveText(process.platform === 'win32' ? '待连接' : '不可用');
	await expect(card.getByRole('button', { name: '连接', exact: true })).toBeEnabled({ enabled: process.platform === 'win32' });
	await expect(info).not.toContainText(/软件包摘要|插件连接|word-files/);
	await expect(info.getByRole('term').filter({ hasText: 'Microsoft Word' })).toHaveCount(0);
	await root.getByRole('tab', { name: '技能', exact: true }).click();
	await root.getByRole('tabpanel', { name: '技能', exact: true }).getByRole('button', { name: 'word', exact: true }).click();
	await expect(root.getByRole('switch', { name: '启用技能' })).toBeVisible();
	const skillInfo = root.locator('.ash-customize-resource-details:visible .extension-detail-info');
	await expect(skillInfo.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
	await expect(skillInfo.getByText('ash.docs', { exact: true })).toBeVisible();

	// Finish closing the Agent Window before quitting the remaining workbench.
	const agentWindow = await application.browserWindow(page);
	const closed = page.waitForEvent('close');
	await agentWindow.evaluate(window => window.close());
	await closed;
	const restarted = await reloadWorkbench('quit');
	const reopened = await restarted.workbench.openAgentsWindow(target.kind);
	await reopened.locator('[data-action-id="sessions.open.customize"] button').click();
	await new QuickAccess(reopened).runCommand('ash.extensions.manageLocal');
	const installedWord = reopened.locator('.ash-customize-grid').getByRole('button', { name: 'Word', exact: true });
	await installedWord.click();
	const details = reopened.locator('.ash-customize-resource-details');
	await expect(details.getByRole('heading', { name: 'Word', exact: true })).toBeVisible();
	await details.getByRole('button', { name: '更多操作', exact: true }).click();
	await reopened.getByRole('menuitem', { name: '卸载', exact: true }).click();
	await reopened.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
	await expect.poll(() => registry.installations()).toEqual([]);
	await expect(details.locator('.extension-connector').filter({ hasText: 'Microsoft Word' })).toHaveCount(0);
	await expect(details.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);

	// After removal the local editor still owns the file picker, saving and undo.
	const file = join(await realpath(testWorkspace.directory), '项目 周报.docx');
	await writeFile(file, zip(new Map([
		['[Content_Types].xml', Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')],
		['_rels/.rels', Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')],
		['word/document.xml', Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Friday report</w:t></w:r></w:p><w:sectPr/></w:body></w:document>')],
	])));
	if (!('windows' in restarted.application)) throw new Error('Expected Electron');
	await restarted.application.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		};
	}, file);
	await reopened.locator('[data-action-id="sessions.open.customize"] button').click();
	await new QuickAccess(reopened).runCommand('sessions.docs.connectLocal');
	const paragraph = reopened.locator('.stanza-arkdown-prose');
	await expect(paragraph).toHaveText('Friday report');
	await paragraph.click();
	await paragraph.press('ControlOrMeta+a');
	await reopened.keyboard.insertText('Monday report');
	await expect.poll(async () => (await readFile(file)).includes('Monday report')).toBe(true);
	await expect(reopened.locator('.ash-docx-status')).toContainText('已保存到本地');
	await expect(paragraph).toBeFocused();
	await paragraph.press('ControlOrMeta+z');
	await expect(paragraph).toHaveText('Friday report');
	await expect.poll(async () => (await readFile(file)).includes('Friday report')).toBe(true);
	await expect(reopened.locator('.ash-docx-status')).toContainText('已保存到本地');
});

test('Signed Word connects to the confirmed running Word application without a file picker', { tag: ['@electron-app-server'] }, async ({ target, workbench, backendFixture }) => {
	test.skip(!wordFixture || process.platform !== 'win32', 'Open an isolated Microsoft Word test document and set ASH_DOCS_WORD_FIXTURE to its name.');
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	const customize = page.locator('[data-action-id="sessions.open.customize"] button');
	await customize.click();
	const root = page.locator('.ash-customize');
	await root.getByRole('tab', { name: '发现', exact: true }).click();
	await root.locator('.ash-segmented-control').getByRole('button', { name: '插件', exact: true }).click();
	const row = root.locator(`[data-resource-id="${registry.packageId}/${wordVersion}"]`);
	await row.locator('.ash-customize-row-name').click();
	await root.getByRole('button', { name: '安装', exact: true }).click();
	await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
	const card = root.locator('.extension-connector').filter({ hasText: 'Microsoft Word' });
	const connect = card.getByRole('button', { name: '连接', exact: true });
	const status = card.locator('.extension-connector-account');
	await expect(connect).toBeEnabled({ timeout: 45_000 });
	await expect(status).toHaveText('待连接');
	await expect(root.getByRole('button', { name: '连接本地 Word 文档…' })).toHaveCount(0);
	await connect.click();
	const consent = page.getByRole('dialog').filter({ hasText: '包括尚未保存的更改' });
	await expect(consent).toContainText(wordFixture!);
	await consent.getByRole('button', { name: '取消', exact: true }).click();
	await connect.click();
	await expect(consent).toContainText(wordFixture!);
	await consent.getByRole('button', { name: '连接', exact: true }).click();
	await expect(root).toBeHidden();
	await customize.click();
	await new QuickAccess(page).runCommand('ash.extensions.manageLocal');
	await root.locator('.ash-customize-grid').getByRole('button', { name: 'Word', exact: true }).click();
	await expect(status).toHaveText('连通');
	await card.getByRole('button', { name: '断开', exact: true }).click();
	await expect(status).toHaveText('待连接');
	await expect(connect).toBeEnabled();
});

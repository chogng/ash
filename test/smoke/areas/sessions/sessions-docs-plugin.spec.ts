import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SignedExtensionRegistry, zip } from '../../../automation/extensionRegistry.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_DOCS_DISTRIBUTION;
const trustedRoot = process.env.ASH_DOCS_TRUSTED_ROOT;
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide the signed Docs distribution and its trusted root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'docs-registry'), distribution, trustedRoot, 'marketplace.docs@ash', ['ash', 'marketplace']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
test.skip(!distribution || !trustedRoot, 'Set ASH_DOCS_DISTRIBUTION and ASH_DOCS_TRUSTED_ROOT to the signed Docs release.');

test('Signed Docs installs from Discover and connects a local Word file', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, backendFixture, testWorkspace, reloadWorkbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	const root = page.locator('.ash-customize');
	await root.getByRole('tab', { name: '插件', exact: true }).click();
	const row = root.locator(`[data-resource-id="${registry.packageId}/0.1.0"]`);
	await expect(row.locator('.ash-customize-row-name')).toHaveText('Docs');
	await expect(row.locator('img')).toBeVisible();
	await row.getByRole('button', { name: '安装 Docs', exact: true }).click();
	await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
	await expect.poll(() => registry.installations()).toMatchObject([{ package: { id: registry.packageId, version: '0.1.0' }, state: 'installed' }]);
	const [installed] = await registry.installations();
	expect(installed.capabilities.map(capability => capability.descriptor.kind).sort()).toEqual(['connector', 'mcp', 'skill']);
	await expect(page.getByRole('treeitem', { name: 'Docs', exact: true })).toBeVisible();
	await expect(row.getByRole('button', { name: '安装 Docs', exact: true })).toHaveCount(0);
	await page.getByRole('navigation', { name: '自定义' }).getByRole('treeitem', { name: 'Docs', exact: true }).click();
	await expect(root.getByRole('heading', { name: 'Docs', exact: true })).toBeVisible();
	await expect(root.getByRole('button', { name: '连接本地 Word 文档…', exact: true })).toBeVisible();
	await expect(root.getByRole('status').filter({ hasText: '更改会自动保存到原文件' })).toBeVisible();
	await expect(root.getByText('可选的只读工具（Python）', { exact: true })).toBeVisible();
	await root.getByRole('tab', { name: '技能', exact: true }).click();
	await expect(root.getByRole('tabpanel', { name: '技能', exact: true }).getByRole('button', { name: 'docs', exact: true })).toBeVisible();
	const file = join(await realpath(testWorkspace.directory), '项目 周报.docx');
	await writeFile(file, zip(new Map([
		['[Content_Types].xml', Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')],
		['_rels/.rels', Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')],
		['word/document.xml', Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Friday report</w:t></w:r></w:p><w:sectPr/></w:body></w:document>')],
	])));
	await application.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		};
	}, file);
	await root.getByRole('button', { name: '连接本地 Word 文档…', exact: true }).click();
	const paragraph = page.locator('.ash-docx-pages p[contenteditable]');
	await expect(paragraph).toHaveText('Friday report');
	await paragraph.fill('Monday report');
	await expect.poll(async () => (await readFile(file)).includes('Monday report')).toBe(true);
	await expect(page.locator('.ash-docx-status')).toContainText('已保存到本地');
	await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
	await paragraph.press('ControlOrMeta+z');
	await expect(paragraph).toHaveText('Friday report');
	await expect.poll(async () => (await readFile(file)).includes('Friday report')).toBe(true);

	const reopened = await (await reloadWorkbench('quit')).workbench.openAgentsWindow(target.kind);
	await reopened.locator('[data-action-id="sessions.open.customize"] button').click();
	const installedDocs = reopened.getByRole('treeitem', { name: 'Docs', exact: true });
	await installedDocs.click();
	const details = reopened.locator('.ash-customize-resource-details');
	await expect(details.getByRole('button', { name: '连接本地 Word 文档…', exact: true })).toBeVisible();
	await details.getByRole('button', { name: '卸载', exact: true }).click();
	await reopened.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
	await expect.poll(() => registry.installations()).toEqual([]);
	await expect(installedDocs).toHaveCount(0);
	await expect(details.getByRole('button', { name: '连接本地 Word 文档…', exact: true })).toHaveCount(0);
});

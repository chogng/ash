import { join } from 'node:path';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_OFFICE_DISTRIBUTION;
const trustedRoot = process.env.ASH_OFFICE_TRUSTED_ROOT;
const plugins = [
	{ id: 'ash.sheets@ash', name: 'Sheets', domain: 'excel', liveRead: 'read_range', application: 'Microsoft Excel', fixture: process.env.ASH_OFFICE_EXCEL_FIXTURE },
	{ id: 'ash.slides@ash', name: 'Slides', domain: 'powerpoint', liveRead: 'read_presentation', application: 'Microsoft PowerPoint', fixture: process.env.ASH_OFFICE_POWERPOINT_FIXTURE },
];
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide a signed Sheets and Slides distribution and its trusted root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'office-registry'), distribution, trustedRoot, plugins[0].id);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
test.skip(!distribution || !trustedRoot || process.platform !== 'win32', 'Set ASH_OFFICE_DISTRIBUTION and ASH_OFFICE_TRUSTED_ROOT on Windows.');

test('Signed Sheets and Slides route their shared document-provider capability to separate applications', { tag: ['@electron-app-server'] }, async ({ target, workbench, backendFixture }) => {
	test.setTimeout(120_000);
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	const customize = page.locator('[data-action-id="sessions.open.customize"] button');
	await customize.click();
	const root = page.locator('.ash-customize');
	const installed = (name: string) => page.getByRole('navigation', { name: '自定义' }).getByRole('treeitem', { name, exact: true });
	await root.getByRole('tab', { name: '插件', exact: true }).click();
	for (const plugin of plugins) {
		const row = root.locator(`[data-resource-id="${plugin.id}/0.2.0"]`);
		await expect(row.locator('.ash-customize-row-name')).toHaveText(plugin.name);
		await expect(row.locator('img')).toBeVisible();
		await row.getByRole('button', { name: `安装 ${plugin.name}`, exact: true }).click();
		await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
		// A fresh profile verifies the bundled interpreters and fetches locked wheels on install.
		await expect(installed(plugin.name)).toBeVisible({ timeout: 45_000 });
	}
	const installations = await registry.installations();
	expect(installations.map(item => item.package.id).sort()).toEqual(plugins.map(plugin => plugin.id));
	for (const item of installations) {
		expect(item.package.version).toBe('0.2.0');
		expect(item.state).toBe('installed');
		expect(item.capabilities.map(cap => cap.descriptor.kind).sort()).toEqual(['connector', 'mcp', 'mcp', 'skill']);
	}

	// Both packages use the same app-only tool name. The provider replies must stay package-scoped.
	for (const { id, name, domain, liveRead, application, fixture } of plugins) {
		await installed(name).click();
		const card = root.getByRole('tabpanel', { name: '概览' }).locator('.extension-connector');
		await expect(card.locator('.extension-connector-name')).toHaveText(application, { timeout: 20000 });
		const info = root.getByRole('complementary', { name: '其他信息' });
		await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
		await expect(info.getByRole('term').filter({ hasText: `${id}: ${domain}-files` })).toBeVisible({ timeout: 20000 });
		const tools = card.locator('.extension-connector-tools');
		await tools.locator('summary').click();
		await expect(tools).toContainText(`mcp_ash_${domain}_read_file`);
		await expect(tools).toContainText(`mcp_ash_${domain}_${liveRead}`);
		await expect(tools).not.toContainText('document_provider');
		const connect = card.getByRole('button', { name: `连接 ${application}…`, exact: true });
		await expect(connect).toBeEnabled({ timeout: 20000 });
		await expect(card).toContainText('可连接');
		if (fixture) {
			await connect.click();
			const consent = page.getByRole('dialog').filter({ hasText: '包括尚未保存的更改' });
			await expect(consent).toContainText(fixture);
			await consent.getByRole('button', { name: '取消', exact: true }).click();
			await connect.click();
			await expect(consent).toContainText(fixture);
			await consent.getByRole('button', { name: '连接', exact: true }).click();
			await expect(root).toBeHidden();
			await customize.click();
			await installed(name).click();
			await expect(card).toContainText(fixture);
			await card.getByRole('button', { name: `断开 ${application} 连接`, exact: true }).click();
			await expect(connect).toBeEnabled();
		}
		await root.getByRole('tab', { name: '技能', exact: true }).click();
		await expect(root.getByRole('tabpanel', { name: '技能', exact: true }).getByRole('button', { name: name.toLowerCase(), exact: true })).toBeVisible();
	}

	for (const { name, application } of plugins) {
		await installed(name).click();
		await expect(root.getByRole('button', { name: `连接 ${application}…`, exact: true })).toBeEnabled({ timeout: 20000 });
		await root.getByRole('button', { name: '更多操作', exact: true }).click();
		await page.getByRole('menuitem', { name: '卸载', exact: true }).click();
		await page.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
		await expect(installed(name)).toHaveCount(0);
	}
	await expect.poll(() => registry.installations()).toEqual([]);
});

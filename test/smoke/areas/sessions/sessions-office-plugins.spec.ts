import { join } from 'node:path';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_OFFICE_DISTRIBUTION;
const trustedRoot = process.env.ASH_OFFICE_TRUSTED_ROOT;
const plugins = [
	{ id: 'ash.sheets@ash', name: 'Excel', domain: 'excel', liveTools: ['read_range', 'set_formulas', 'clear_range'], application: 'Microsoft Excel', fixture: process.env.ASH_OFFICE_EXCEL_FIXTURE },
	{ id: 'ash.slides@ash', name: 'PowerPoint', domain: 'powerpoint', liveTools: ['read_presentation', 'add_blank_slide', 'move_slide', 'set_slide_hidden', 'set_background', 'add_shape', 'add_image', 'move_shape', 'add_table', 'set_table_cell'], application: 'Microsoft PowerPoint', fixture: process.env.ASH_OFFICE_POWERPOINT_FIXTURE },
];
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide a signed Excel and PowerPoint distribution and its trusted root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'office-registry'), distribution, trustedRoot, plugins[0].id, ['ash', 'marketplace']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });
test.skip(!distribution || !trustedRoot, 'Set ASH_OFFICE_DISTRIBUTION and ASH_OFFICE_TRUSTED_ROOT.');

test('Signed Excel and PowerPoint route their shared document-provider connector to separate applications', { tag: ['@electron-app-server'] }, async ({ target, workbench, backendFixture }) => {
	test.setTimeout(120_000);
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind);
	const customize = page.locator('[data-action-id="sessions.open.customize"] button');
	await customize.click();
	const root = page.locator('.ash-customize');
	const openInstalled = async (name: string) => {
		await new QuickAccess(page).runCommand('ash.extensions.manageLocal');
		await root.locator('.ash-customize-grid').getByRole('button', { name, exact: true }).click();
	};
	await root.getByRole('tab', { name: '发现', exact: true }).click();
	await root.locator('.ash-segmented-control').getByRole('button', { name: '插件', exact: true }).click();
	for (const plugin of plugins) {
		const row = root.locator(`[data-resource-id="${plugin.id}/0.4.0"]`);
		await expect(row.locator('.ash-customize-row-name')).toHaveText(plugin.name);
		await expect(row.locator('img')).toBeVisible();
		await row.locator('.ash-customize-row-name').click();
		const tools = root.locator('.extension-connector-tools');
		await tools.locator('summary').click();
		await expect(tools).toContainText(`mcp_ash_${plugin.domain}_read_file`);
		for (const liveTool of plugin.liveTools) {
			await expect(tools).toContainText(`mcp_ash_${plugin.domain}_${liveTool}`);
		}
		await expect(tools).not.toContainText('document_provider');
		await root.getByRole('button', { name: '安装', exact: true }).click();
		await page.getByRole('dialog', { name: '安装', exact: true }).getByRole('button', { name: '安装', exact: true }).click();
		// A fresh profile verifies the bundled interpreters and fetches locked wheels on install.
		await expect.poll(async () => (await registry.installations()).find(item => item.package.id === plugin.id)?.state, { timeout: 45_000 }).toBe('installed');
		await root.getByRole('button', { name: '返回插件' }).click();
	}
	const installations = await registry.installations();
	expect(installations.map(item => item.package.id).sort()).toEqual(plugins.map(plugin => plugin.id));
	for (const item of installations) {
		expect(item.package.version).toBe('0.4.0');
		expect(item.state).toBe('installed');
		expect(item.capabilities.map(cap => cap.descriptor.kind).sort()).toEqual(['connector', 'mcp', 'mcp', 'skill']);
	}

	// Both packages use the same app-only tool name. The provider replies must stay package-scoped.
	for (const { id, name, domain, application, fixture } of plugins) {
		await openInstalled(name);
		const card = root.getByRole('tabpanel', { name: '概览' }).locator('.extension-connector');
		await expect(card.locator('.extension-connector-name')).toHaveText(application, { timeout: 20000 });
		const info = root.getByRole('complementary', { name: '其他信息' });
		await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
		await expect(info.getByText(id.split('@')[0], { exact: true })).toBeVisible();
		const connect = card.getByRole('button', { name: '连接', exact: true });
		await expect(connect).toBeEnabled({ enabled: process.platform === 'win32', timeout: 20000 });
		await expect(card.locator('.extension-connector-account')).toHaveText(process.platform === 'win32' ? '待连接' : '不可用');
		if (process.platform === 'win32' && fixture) {
			await connect.click();
			const consent = page.getByRole('dialog').filter({ hasText: '包括尚未保存的更改' });
			await expect(consent).toContainText(fixture);
			await consent.getByRole('button', { name: '取消', exact: true }).click();
			await connect.click();
			await expect(consent).toContainText(fixture);
			await consent.getByRole('button', { name: '连接', exact: true }).click();
			await expect(root).toBeHidden();
			await customize.click();
			await openInstalled(name);
			await expect(card.locator('.extension-connector-account')).toHaveText('连通');
			await card.getByRole('button', { name: '断开', exact: true }).click();
			await expect(connect).toBeEnabled();
		}
		await root.getByRole('tab', { name: '功能', exact: true }).click();
		const features = root.getByRole('tabpanel', { name: '功能', exact: true });
		await expect(features).toContainText('连接器：document-provider');
		await expect(features).toContainText(`技能：${domain}`);
		await expect(features).toContainText(`MCP：${domain}-files — ${name} 文件编辑`);
		await expect(features).toContainText(`MCP：${domain}-live — ${name} 实时编辑`);
		await expect(features).toContainText(`读取和编辑 Windows 版 ${application} 中打开的文档`);
		await root.getByRole('tab', { name: '技能', exact: true }).click();
		await expect(root.getByRole('tabpanel', { name: '技能', exact: true }).getByRole('button', { name: domain, exact: true })).toBeVisible();
	}

	for (const { id, name } of plugins) {
		await openInstalled(name);
		await expect(root.getByRole('button', { name: '连接', exact: true })).toBeEnabled({ enabled: process.platform === 'win32', timeout: 20000 });
		await root.getByRole('button', { name: '更多操作', exact: true }).click();
		await page.getByRole('menuitem', { name: '卸载', exact: true }).click();
		await page.getByRole('dialog', { name: '卸载扩展', exact: true }).getByRole('button', { name: '卸载', exact: true }).click();
		await expect.poll(async () => (await registry.installations()).some(item => item.package.id === id)).toBe(false);
	}
	await expect.poll(() => registry.installations()).toEqual([]);
});

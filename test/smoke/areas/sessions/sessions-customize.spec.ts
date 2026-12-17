import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { exportArchive, SignedExtensionRegistry, zip } from '../../../automation/extensionRegistry.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { expect, test } from '../../../automation/test.js';
import type { Locator, Page } from '@playwright/test';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';

async function useCustomMenus(page: Page): Promise<void> {
	await (async () => {
		const snapshot = await readUserSettings(page);
		const settings = JSON.parse(snapshot.content) as Record<string, unknown>;
		settings['window.menuStyle'] = 'custom';
		await writeUserSettings(page, JSON.stringify(settings), snapshot.revision);
	})();
}

async function openSettings(page: Page, label = 'Settings'): Promise<Locator> {
	await page.locator('.ash-sessions-activity-bottom button').last().click();
	await page.getByRole('menuitem', { name: label, exact: true }).click();
	const settings = page.locator('.ash-sessions-settings');
	await expect(settings).toBeVisible();
	return settings;
}

const advisorModelLabel = /^Advisor model:/u;
const solAdvisorOption = /^Sol 6\.1(?: |$)/u;

async function selectSolAdvisor(page: Page, control: Locator): Promise<void> {
	await control.click();
	await page.getByRole('menuitem', { name: solAdvisorOption }).press('ArrowRight');
	await page.getByRole('menuitemradio', { name: 'High', exact: true }).press('Enter');
	await expect(control).toHaveAccessibleName('Advisor model: Sol 6.1 High');
}

test('Settings opens Advisor and Hooks in their own categories', async ({ target, workbench }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	const workbenchPage = workbench.page;
	await workbenchPage.keyboard.press('ControlOrMeta+,');
	const workbenchSettings = workbenchPage.locator('.ash-settings-editor');
	const chatGroup = workbenchSettings.locator('[data-settings-group-id="agents"]');
	await expect(chatGroup).toHaveText('Chat');
	await chatGroup.click();
	const agentsCategory = workbenchSettings.locator('[data-settings-category-id="agents"]');
	await expect(agentsCategory).toHaveText('Agents');
	await agentsCategory.click();
	const workbenchAdvisor = workbenchSettings.getByRole('group', { name: 'Advisor', exact: true });
	const workbenchModel = workbenchAdvisor.getByRole('button', { name: advisorModelLabel });
	await expect(workbenchModel).toBeVisible();
	if (target.appServerMode === 'required') {
		await expect(workbenchModel).toBeEnabled();
		await workbenchModel.focus();
		await workbenchModel.press('Alt+F1');
		const advisorHelp = workbenchPage.getByRole('dialog', { name: 'Accessibility Help', exact: true });
		await expect(advisorHelp.getByRole('textbox')).toHaveValue(/Advisor settings[\s\S]*Inherit from chat[\s\S]*Disable/u);
		await advisorHelp.getByRole('textbox').press('Escape');
		await expect(workbenchModel).toBeFocused();
		await selectSolAdvisor(workbenchPage, workbenchModel);
	}
	await workbenchPage.locator('.ash-modal-editor-close').click();
	const page = await workbench.openAgentsWindow(target.kind);
	const failures: string[] = [];
	page.on('pageerror', error => failures.push(error.message));
	const settings = await openSettings(page);
	const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
	await expect(navigation.getByRole('button', { name: 'Personalization', exact: true })).toHaveCount(0);
	await expect(navigation.getByRole('button', { name: 'Extensions', exact: true })).toHaveCount(0);
	for (const name of ['General', 'Appearance', 'Models']) await expect(navigation.getByRole('button', { name, exact: true })).toBeVisible();
	await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
	const advisor = settings.getByRole('group', { name: 'Advisor', exact: true });
	const advisorModel = advisor.getByRole('button', { name: advisorModelLabel });
	await expect(advisorModel).toBeVisible();
	if (target.appServerMode === 'required') {
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Sol 6.1 High');
		await navigation.getByRole('button', { name: 'Models', exact: true }).click();
		const visibility = settings.getByRole('switch', { name: 'Show Sol 6.1 in model picker', exact: true });
		const modelSearch = settings.getByRole('combobox', { name: 'Search models', exact: true });
		await expect(visibility).toBeChecked();
		await expect(settings.locator('[data-settings-tree-item-id^="models.providers."]:not([data-settings-tree-item-id^="models.providers.custom-"]):has(input[type="password"])').filter({ has: page.getByRole('heading', { name: 'Meta', exact: true }) })).toBeVisible();
		await visibility.press('Space');
		await expect(visibility).not.toBeChecked();
		await expect(visibility).toBeEnabled();
		await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Sol 6.1 High');
		await advisorModel.click();
		await expect(page.getByRole('menuitem', { name: 'Sol 6.1 High', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await navigation.getByRole('button', { name: 'Models', exact: true }).click();
		await modelSearch.fill('Sol 6.1');
		await expect(visibility).not.toBeChecked();
		await visibility.press('Space');
		await expect(visibility).toBeChecked();
		await expect(visibility).toBeEnabled();
		await navigation.getByRole('button', { name: 'Agents', exact: true }).click();
		await advisorModel.click();
		await page.getByRole('menuitemradio', { name: 'Disable', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Disable');
		await page.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);
		await openSettings(page);
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Agents', exact: true }).click();
		await expect(advisorModel).toBeEnabled();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Disable');
		await advisorModel.click();
		await expect(page.getByRole('menuitemradio', { name: 'Disable', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.getByRole('menuitemradio', { name: 'Inherit from chat', exact: true }).click();
		await expect(advisorModel).toHaveAccessibleName('Advisor model: Inherit from chat');
		await selectSolAdvisor(page, advisorModel);
	}
	await navigation.getByRole('button', { name: 'Hooks', exact: true }).click();
	await expect(advisor).toHaveCount(0);
	const hookSettings = settings.locator('[data-settings-tree-group-id="sessions.hooks.group"]');
	const global = page.locator('.ash-sessions-settings-toolbar').getByRole('tab', { name: 'Global', exact: true });
	await expect(global).toHaveAttribute('aria-selected', 'true');
	await expect(hookSettings.locator('[data-settings-tree-group-id^="sessions.hooks."]')).toHaveCount(33);
	await global.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: 'Accessibility Help', exact: true })).toBeVisible();
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Agent Hooks[\s\S]*Global and Code project tabs/u);
	await page.keyboard.press('Escape');
	await expect(global).toBeFocused();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App' }).click();
	await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
	await expect(settings).toHaveCount(0);
	await expect(page.getByRole('tabpanel', { name: 'Your skills', exact: true })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Customize', exact: true })).toHaveCount(0);
	await expect(page.locator('.ash-customize').getByRole('tab')).toHaveText(['Yours', 'Discover']);
	await expect(page.locator('.ash-extensions-view-container')).toHaveCount(0);
	expect(failures).toEqual([]);
});

test.describe('Signed discovery catalog', () => {
	test.use({
		backendFixture: async ({ testWorkspace }, use) => {
			const registry = await SignedExtensionRegistry.createLanguagePack(resolve(testWorkspace.directory, 'discovery-registry'));
			try { await use(registry); } finally { await registry.close(); }
		},
	});

	test('Discover reuses the verified registry after restart until explicitly refreshed', { tag: ['@electron-app-server'] }, async ({ target, workbench, backendFixture, reloadWorkbench }) => {
		const registry = backendFixture as SignedExtensionRegistry;
		const open = async () => {
			const page = await workbench.openAgentsWindow(target.kind);
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const discover = page.locator('.ash-customize').getByRole('tab', { name: 'Discover', exact: true });
			await expect(discover).toHaveAttribute('aria-selected', 'true');
			const root = page.locator('.ash-customize');
			await expect(root.getByRole('tab')).toHaveText(['Yours', 'Discover']);
			await expect(root.getByRole('tabpanel', { name: 'Discover', exact: true })).toBeVisible();
			// This registry contains only a language pack. An empty category is a successful read.
			for (const name of ['Skills', 'Plugins']) {
				await root.locator('.ash-segmented-control').getByRole('button', { name, exact: true }).click();
				const panel = root.getByRole('tabpanel', { name: `Discover ${name.toLowerCase()}`, exact: true });
				await expect(panel).toHaveAttribute('aria-busy', 'false');
				await expect(panel.locator('.ash-customize-message')).toHaveText('No resources are available from these sources.');
			}
			return root;
		};
		await open();
		expect(registry.requests.some(request => request.path === '/metadata/timestamp.json')).toBe(true);
		const count = registry.requests.length;
		registry.publishUpdate();
		({ workbench } = await reloadWorkbench('quit'));
		const root = await open();
		expect(registry.requests).toHaveLength(count);
		await root.getByRole('button', { name: 'Refresh', exact: true }).click();
		await expect(root.getByRole('tabpanel', { name: 'Discover plugins' })).toHaveAttribute('aria-busy', 'false');
		expect(registry.requests.slice(count).filter(request => request.path === '/metadata/timestamp.json')).toMatchObject([{ release: 2, status: 200 }]);
		expect(registry.requests.some(request => request.path.endsWith('.zip'))).toBe(false);
	});

	test('applying an update bypasses the cached catalog without refreshing every visit', { tag: ['@electron-app-server'] }, async ({ workbench, application, backendFixture }) => {
		const registry = backendFixture as SignedExtensionRegistry;
		const [first, latest] = registry.releases;
		await workbench.quickaccess.runCommand('ash.extensions.open');
		const view = workbench.page.locator('.ash-extensions-view-container');
		const search = view.getByRole('searchbox');
		await search.fill('language-pack-zh-cn');
		await search.press('Enter');
		const row = view.locator(`[data-package-id="${registry.packageId}"]`);
		await expect(row).toContainText(first.version);
		await workbench.dialogs.confirm(application, 'Install', 'Install', () => row.getByRole('button', { name: 'Install', exact: true }).click());
		await expect.poll(() => registry.installations()).toMatchObject([{ package: { version: first.version } }]);
		registry.publishUpdate();
		await workbench.quickaccess.runCommand('ash.extensions.installed');
		const installation = (await registry.installations())[0];
		await view.locator(`[data-installation-id="${installation.installationId}"]`).click();
		const update = workbench.page.locator('.ash-extension-editor').getByRole('button', { name: 'Update', exact: true });
		await expect(update).toBeEnabled();
		expect(registry.requests.some(request => request.release === 2)).toBe(false);
		await update.click();
		await expect.poll(() => registry.installations()).toMatchObject([{ package: { id: registry.packageId, version: latest.version, digest: latest.digest }, state: 'installed' }]);
		expect(registry.requests).toContainEqual(expect.objectContaining({ path: '/metadata/timestamp.json', release: 2, status: 200 }));
	});
});

test.describe('Signed Agent plugins', () => {
	const distribution = process.env.ASH_PLUGINS_DISTRIBUTION;
	const trustedRoot = process.env.ASH_PLUGINS_TRUSTED_ROOT;
	test.skip(!distribution || !trustedRoot, 'Supply ASH_PLUGINS_DISTRIBUTION and ASH_PLUGINS_TRUSTED_ROOT for the signed plugin catalog.');
	test.use({
		electronUserSettings: { 'workbench.locale': 'en', 'window.startupWindow': 'ide' },
		backendFixture: async ({ testWorkspace }, use) => {
			if (!distribution || !trustedRoot) throw new Error('Provide a signed plugin distribution and its trusted root.');
			const registry = await SignedExtensionRegistry.createEditor(resolve(testWorkspace.directory, 'plugins-registry'),
				distribution, trustedRoot, 'ash.chatgpt-web@ash', ['ash', 'marketplace']);
			try { await use(registry); } finally { await registry.close(); }
		},
	});

	async function listedRelease(id: string) {
		const listings: { id: string; version: string; updatedAt: string; }[] = JSON.parse(await readFile(resolve(distribution!, 'catalog-data.json'), 'utf8'));
		const release = listings.find(item => item.id === id);
		if (!release) { throw new Error('Missing Marketplace release for ' + id); }
		const metadata = JSON.parse(await readFile(resolve(distribution!, 'metadata/publishers%2Fash.json'), 'utf8'));
		const target = metadata.signed.targets['packages/' + id + '/' + release.version + '.zip'];
		return { ...release, digest: target.custom.marketplacePackage.packageDigest as string };
	}

	for (const [name, id] of [['Commit', 'ash.commit'], ['Markdown', 'ash.markdown-editing']]) {
		test(`Signed skill details keep the verified developer and identifier after installation of ${name}`, { tag: '@electron-app-server' }, async ({ target, workbench, backendFixture }) => {
			const registry = backendFixture as SignedExtensionRegistry;
			const page = await workbench.openAgentsWindow(target.kind, 'chat');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
			const row = root.getByRole('button', { name, exact: true });
			await expect(row).toHaveCount(1);
			await row.click();
			const detail = root.locator('.ash-customize-resource-details:visible');
			const info = detail.locator('.extension-detail-info');
			const { version, updatedAt: date, digest } = await listedRelease(id.replace('.', '/'));
			const expectRelease = async () => {
				await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', 'Verified']);
				for (const field of [id, version, date]) {
					await expect(info.getByText(field, { exact: true })).toBeVisible();
				}
				await expect(info.getByText('Marketplace', { exact: true })).toHaveCount(0);
				await expect(info).not.toContainText('@ash');
			};
			await expectRelease();
			await detail.getByRole('button', { name: 'Install', exact: true }).click();
			await expect.poll(() => registry.installations()).toMatchObject([{ package: { id: id + '@ash', version, digest }, state: 'installed' }]);
			await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
			await row.click();
			await expect(detail.getByRole('switch', { name: 'Enable skill' })).toBeVisible();
			await expectRelease();
			await test.info().attach('installed-skill.png', { body: await info.screenshot(), contentType: 'image/png' });
		});
	}

	test('Signed plugins show standalone and connected MCP servers without exposing internal IDs', { tag: '@electron-app-server' }, async ({ target, workbench, backendFixture }) => {
		const registry = backendFixture as SignedExtensionRegistry;
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const details = root.locator('.ash-customize-resource-details:visible');
		const openPlugin = async (name: string, id: string) => {
			const row = root.getByRole('button', { name, exact: true });
			await expect(row).toHaveCount(1);
			await row.click();
			const info = details.locator('.extension-detail-info');
			await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', 'Verified']);
			await expect(info.getByText(id, { exact: true })).toHaveCount(0);
			await expect(info.getByText('Marketplace', { exact: true })).toHaveCount(0);
			await expect(info).not.toContainText('@ash');
			await test.info().attach(`${id}-details.png`, { body: await info.screenshot(), contentType: 'image/png' });
		};
		for (const [name, id, connector] of [['Linear', 'ash.linear', 'Linear'], ['Word', 'ash.docs', 'Microsoft Word']]) {
			await openPlugin(name, id);
			const overview = details.getByRole('tabpanel', { name: 'Overview' });
			await expect(overview.getByRole('heading', { name: 'Connectors' })).toBeVisible();
			const card = overview.locator('.extension-connector').filter({ has: page.getByRole('button', { name: 'Connect', exact: true }) });
			await expect(card.locator('.extension-connector-name')).toHaveText(connector);
			await expect(overview.getByRole('heading', { name: 'MCP Servers' })).toBeVisible();
			await expect(overview.locator('.extension-connector')).toHaveCount(2);
			await expect(card.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
			await expect(card.locator('.extension-connector-account')).toHaveText('Install the plugin to connect.');
			await expect(details.locator('.extension-detail-icon img')).toBeVisible();
			await expect(card.locator('.extension-connector-row > img')).toHaveAttribute('src', (await details.locator('.extension-detail-icon img').getAttribute('src'))!);
			await details.screenshot({ path: test.info().outputPath(`${id}-overview.png`) });
			await root.getByRole('button', { name: /^Back to / }).click();
		}
		await openPlugin('ChatGPT Web', 'ash.chatgpt-web');
		await expect(details.locator('.extension-connector')).toHaveCount(3);
		await expect(details.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
		await details.getByRole('button', { name: 'Install', exact: true }).click();
		const { version, digest } = await listedRelease('ash/chatgpt-web');
		await expect.poll(() => registry.installations()).toMatchObject([{ package: { id: registry.packageId, version, digest }, state: 'installed' }]);
		const [installation] = await registry.installations();
		expect(installation.capabilities.filter(cap => cap.descriptor.kind === 'mcp')).toHaveLength(3);
		await details.getByRole('button', { name: 'More Actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
		await expect(details.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
	});

	test('Linear replaces the connector preview after installation and restores it on removal', { tag: '@electron-app-server' }, async ({ target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: 'Linear', exact: true }).click();
		const details = root.locator('.ash-customize-resource-details:visible');
		const card = details.locator('.extension-plugin-connectors').filter({ has: page.getByRole('heading', { name: 'Connectors' }) });
		const connect = card.getByRole('button', { name: /^Connect( with API token)?$/u });
		await expect(connect).toBeDisabled();
		await details.getByRole('button', { name: 'Install', exact: true }).click();
		await expect(card.locator('.extension-connector-address > span')).toHaveText('https://mcp.linear.app/mcp');
		await expect(connect).toBeEnabled();
		await expect(card.locator('.extension-connector-account')).toHaveText('Pending sign-in');
		await details.screenshot({ path: testInfo.outputPath('linear-installed.png') });
		await details.getByRole('button', { name: 'More Actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
		await expect(card.locator('.extension-connector-account')).toHaveText('Install the plugin to connect.');
		await expect(connect).toBeDisabled();
		await expect(card.locator('.extension-connector-address > span')).toHaveText('https://mcp.linear.app/mcp');
	});
});

test.describe('Marketplace plugin actions', () => {
	test.use({
		backendFixture: async ({ testWorkspace }, use) => {
			const registry = await SignedExtensionRegistry.createPlugin(resolve(testWorkspace.directory, 'plugin-registry'), 'notes', {
				version: '1.0.0', displayName: 'Signed Notes', description: 'Organize notes.',
				license: 'MIT', uiTargets: ['agents'], capabilities: [{ kind: 'skill', id: 'notes', path: 'skill/SKILL.md' }],
			}, new Map([['skill/SKILL.md', Buffer.from('---\nname: notes\ndescription: Organize notes.\n---\n# Notes\n')]]), new Set());
			try { await use(registry); } finally { await registry.close(); }
		},
	});

	test('Export and uninstall a signed marketplace plugin', { tag: '@electron-app-server' }, async ({ application, target, workbench, backendFixture }, testInfo) => {
		if (!('windows' in application)) { throw new Error('Expected Electron'); }
		const registry = backendFixture as SignedExtensionRegistry;
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: 'Signed Notes', exact: true }).click();
		const details = root.locator('.ash-customize-resource-details:visible');
		await details.getByRole('button', { name: 'Install', exact: true }).click();
		const more = details.getByRole('button', { name: 'More Actions', exact: true });
		await expect(details).toHaveAttribute('aria-busy', 'false');
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Update', exact: true })).toBeEnabled();
		await exportArchive(application, page, testInfo.outputPath('marketplace.zip'), page.getByRole('menuitem', { name: 'Export', exact: true }));
		await more.click();
		await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
		await expect.poll(() => registry.installations()).toEqual([]);
		await expect(details.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
	});
});

test.describe('Offline Agent plugins', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN', 'screenshot.globalShortcut': false } });

	const pluginFiles = (version: string) => new Map([
		['plugin.json', Buffer.from(JSON.stringify({
			$schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json', name: 'offline-notes', version,
			description: 'Organize notes into decisions and next steps.',
		}))],
		['skills/offline-notes/SKILL.md', Buffer.from([
			'---', 'name: offline-notes', 'description: Organize meeting notes into decisions and next steps.', '---',
			'Summarize the supplied notes in their original language. Group decisions, action items and open questions.',
			'Include owners and deadlines only when stated in the notes.',
		].join('\n'))],
	]);

	for (const method of ['Choose folder', 'Drop folder']) {
		test(`${method} recognizes a skill and a plugin with a bundled skill`, { tag: '@electron-app-server' }, async ({ target, workbench }, testInfo) => {
			const page = await workbench.openAgentsWindow(target.kind, 'chat');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			const chooseFolder = async (name: string, entries: ReadonlyMap<string, Buffer>) => {
				const folder = testInfo.outputPath(name);
				for (const [path, bytes] of entries) {
					const file = resolve(folder, path);
					await mkdir(dirname(file), { recursive: true });
					await writeFile(file, bytes);
				}
				await root.getByRole('button', { name: '添加', exact: true }).click();
				await page.getByRole('menuitem', { name: '导入插件或技能', exact: true }).click();
				const drop = root.getByRole('button', { name: /将文件或文件夹拖到此处/ });
				if (method === 'Drop folder') {
					const bounds = (await drop.boundingBox())!;
					const session = await page.context().newCDPSession(page);
					try {
						for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
							await session.send('Input.dispatchDragEvent', {
								type, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
								data: { items: [], files: [folder], dragOperationsMask: 1 },
							});
						}
					} finally {
						await session.detach();
					}
					return;
				}
				await drop.click();
				const [picker] = await Promise.all([
					page.waitForEvent('filechooser'),
					page.getByRole('menuitem', { name: '选择文件夹…', exact: true }).click(),
				]);
				await picker.setFiles(folder);
			};
			await chooseFolder('notes-plugin', pluginFiles('1.0.0'));
			const details = root.locator('.ash-customize-resource-details');
			await expect(details.getByRole('heading', { name: 'offline-notes' })).toBeVisible();
			await expect(details.getByRole('switch')).not.toBeChecked();
			await root.getByRole('button', { name: '返回发现' }).click();
			await chooseFolder('folder-checklist', new Map([
				['SKILL.md', Buffer.from('---\nname: folder-checklist\ndescription: Write a checklist.\n---\nUse the checklist template.\n')],
				['references/template.md', Buffer.from('Checklist template')],
			]));
			await expect(root.getByRole('tab', { name: '我的' })).toHaveAttribute('aria-selected', 'true');
			await expect(root.getByRole('button', { name: 'folder-checklist', exact: true })).toBeVisible();
		});
	}

	test('Import a personal skill from Discover and open it in Yours', { tag: '@electron-app-server' }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: '添加', exact: true }).click();
		await page.getByRole('menuitem', { name: '导入插件或技能', exact: true }).click();
		await root.getByRole('button', { name: /将文件或文件夹拖到此处/ }).click();
		const [picker] = await Promise.all([
			page.waitForEvent('filechooser'),
			page.getByRole('menuitem', { name: '选择文件…', exact: true }).click(),
		]);
		await picker.setFiles({
			name: 'SKILL.md', mimeType: 'text/markdown',
			buffer: Buffer.from('---\nname: offline-checklist\ndescription: Organize notes into a checklist.\n---\nList the action items.\n'),
		});
		await expect(root.getByRole('tab', { name: '我的' })).toHaveAttribute('aria-selected', 'true');
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: '技能' })).toHaveAttribute('aria-pressed', 'true');
		await root.getByRole('button', { name: 'offline-checklist', exact: true }).click();
		const details = root.locator('.ash-customize-resource-details');
		await details.getByRole('tab', { name: '说明', exact: true }).click();
		await expect(details.getByRole('tabpanel')).toContainText('List the action items.');
	});

	test('Offline plugin upload, export, update and uninstall in Customize', { tag: '@electron-app-server' }, async ({ application, target, workbench }, testInfo) => {
		if (!('windows' in application)) { throw new Error('Expected Electron'); }
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const openUpload = async () => {
			await root.getByRole('button', { name: '添加', exact: true }).click();
			await page.getByRole('menuitem', { name: '导入插件或技能', exact: true }).click();
			await expect(root.getByRole('heading', { name: '导入插件或技能', exact: true })).toBeVisible();
		};
		const archive = (version: string) => zip(pluginFiles(version));
		await openUpload();
		const drop = root.getByRole('button', { name: /将文件或文件夹拖到此处/ });
		await page.screenshot({ path: testInfo.outputPath('upload-zh.png') });
		await drop.evaluate((element, bytes) => {
			const dataTransfer = new DataTransfer();
			dataTransfer.items.add(new File([new Uint8Array(bytes)], 'notes.zip', { type: 'application/zip' }));
			element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
		}, [...archive('1.0.0')]);
		const details = root.locator('.ash-customize-resource-details');
		await expect(details.getByRole('heading', { name: 'offline-notes' })).toBeVisible();
		await expect(details.getByRole('switch')).not.toBeChecked();
		const more = details.getByRole('button', { name: '更多操作', exact: true });
		const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
		await more.click();
		await expect(page.locator('.ash-menu').getByRole('menuitem')).toHaveText(['更新', '导出', '复制标识符', '卸载']);
		await page.screenshot({ path: testInfo.outputPath('plugin-menu-zh.png') });
		const path = testInfo.outputPath('exported.zip');
		await exportArchive(application, page, path, menu('导出'));
		await more.click();
		const [chooser] = await Promise.all([page.waitForEvent('filechooser'), menu('更新').click()]);
		await chooser.setFiles({ name: 'notes.plugin', mimeType: 'application/zip', buffer: archive('2.0.0') });
		await expect(details.getByText('2.0.0', { exact: true })).toBeVisible();
		await more.click();
		await menu('卸载').click();
		await page.getByRole('dialog').getByRole('button', { name: '卸载', exact: true }).click();
		await expect(more).toBeHidden();
		await root.getByRole('button', { name: '返回发现' }).click();
		await openUpload();
		await drop.click();
		const [picker] = await Promise.all([page.waitForEvent('filechooser'), menu('选择文件…').click()]);
		await picker.setFiles(path);
		await expect(details.getByText('1.0.0', { exact: true })).toBeVisible();
		await expect(details.getByRole('switch')).not.toBeChecked();
	});
});

test.describe('Built-in Agent plugins', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN', 'screenshot.globalShortcut': false } });

	test('Built-in skill details use the release identity and keep the original invocation name', { tag: '@electron-app-server' }, async ({ target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
		await page.getByRole('tabpanel', { name: '你的技能' }).getByRole('button', { name: 'create-instructions', exact: true }).press('Enter');
		const detail = page.locator('.ash-customize-resource-details');
		const info = detail.getByRole('complementary');
		await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
		await expect(info.locator('dt')).toHaveText(['开发者', '标识符', '版本', '更新日期', '来源', '兼容性']);
		await expect(info.locator('dd').nth(1)).toHaveText('ash.create-instructions');
		await expect(info.getByText('内置', { exact: true })).toBeVisible();
		await expect(detail.getByRole('switch', { name: '启用技能' })).toBeChecked();
		await page.screenshot({ path: testInfo.outputPath('create-instructions.png') });
		await detail.getByRole('tab', { name: '诊断', exact: true }).click();
		await expect(detail.getByRole('tabpanel', { name: '诊断' })).toContainText('$create-instructions');
		await detail.getByRole('tab', { name: '说明', exact: true }).click();
		await expect(detail.getByRole('tabpanel', { name: '说明' })).toContainText('Create instructions');
	});

	test('GitHub starts enabled in Customize and retains explicit disablement after restart', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, reloadWorkbench }) => {
		const openPlugins = async (page: Page) => {
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
			const installedSkills = page.getByRole('tabpanel', { name: '你的技能', exact: true });
			await expect(installedSkills.getByRole('button', { name: 'code-review', exact: true })).toBeVisible();
			await expect(installedSkills.getByRole('button', { name: 'github-workflow', exact: true })).toHaveCount(0);
			await new QuickAccess(page).runCommand('ash.extensions.manageLocal');
			const plugins = page.getByRole('tabpanel', { name: '你的插件', exact: true });
			const row = plugins.getByRole('button', { name: 'GitHub', exact: true });
			await expect(row).toHaveAccessibleDescription(/拉取请求/);
			await expect(row).toHaveCSS('padding', '12px 52px 12px 12px');
			await expect(row).toHaveCSS('gap', '12px');
			await expect(plugins.getByRole('heading', { name: '你的插件', exact: true })).toBeVisible();
			const icon = row.locator('[data-ash-icon-id="github"]');
			await expect(icon).toHaveCSS('width', '32px');
			await expect(icon).toHaveCSS('height', '32px');
			await expect(row).not.toContainText(/已启用|已禁用/);
			await expect(plugins.locator('[data-resource-id="builtIn/ash.github-authentication"]')).toHaveCount(0);
			return row;
		};
		let page = await workbench.openAgentsWindow(target.kind);
		const row = await openPlugins(page);
		await row.click();
		let toggle = page.getByRole('switch', { name: '启用扩展' });
		await expect(toggle).toBeChecked();
		await expect(page.locator('.extension-detail-icon [data-ash-icon-id="github"]')).toBeVisible();
		const detail = page.locator('.ash-customize-resource-details');
		await expect(detail.getByRole('heading', { name: 'GitHub', exact: true })).toHaveCount(1);
		const more = detail.getByRole('button', { name: '更多操作', exact: true });
		await more.click();
		await expect(page.getByRole('menuitem', { name: '更新', exact: true })).toBeEnabled();
		await expect(page.getByRole('menuitem', { name: '导出', exact: true })).toBeDisabled();
		await expect(page.getByRole('menuitem', { name: '卸载', exact: true })).toBeDisabled();
		await page.screenshot({ path: test.info().outputPath('github-more-zh.png') });
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await expect(detail.locator('.extension-summary')).toHaveText('处理议题和拉取请求，查看 CI 状态。');
		const info = detail.getByRole('complementary');
		await expect(info).not.toContainText('ash.github');
		await expect(info.locator('dt')).toHaveText(['开发者', '版本', '适用窗口', '更新日期', '来源']);
		const developer = info.locator('.extension-info-developer');
		await expect(developer.locator(':scope > span')).toHaveText(['Ash', '已验证']);
		const verified = developer.locator('.extension-info-verified');
		await expect(verified.locator('[data-ash-icon-id="verified"]')).toHaveCSS('font-size', '20px');
		await expect(verified).toHaveCSS('align-items', 'center');
		const windowTags = info.locator('.extension-info-tags > span');
		await expect(windowTags).toHaveText(['IDE', 'Agent']);
		for (const tag of await windowTags.all()) {
			await expect(tag).toHaveCSS('font-size', '14px');
			await expect(tag).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}
		await expect(info).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(info.getByRole('heading', { name: '安装', exact: true })).toHaveCount(0);
		await expect(info.locator('dd').nth(3)).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
		await expect(info.locator('dd').last()).toHaveText('内置');
		await test.info().attach('ash.github-details.png', { body: await info.screenshot(), contentType: 'image/png' });
		await expect(info.getByRole('link', { name: 'README.md' })).toHaveCount(0);
		await expect(info.getByRole('heading', { name: '资源' })).toHaveCount(0);
		await expect(detail.getByRole('tab')).toHaveText(['概览', '功能', '权限', '技能']);
		const overview = detail.getByRole('tabpanel', { name: '概览' });
		await expect(overview).toContainText('在聊天中粘贴拉取请求链接');
		await expect(overview).not.toContainText('处理议题和拉取请求，查看 CI 状态。');
		const connector = overview.locator('.extension-connector');
		await expect(connector.locator('.extension-connector-row')).not.toContainText('未连接');
		const connect = connector.getByRole('button', { name: '连接', exact: true });
		await expect(connect).toBeEnabled();
		await expect(connect).toHaveCSS('padding', '2px 8px');
		await expect(connect).toHaveCSS('min-height', '28px');
		await expect(connect).toHaveCSS('border-radius', '8px');
		await expect(connector.locator('dt')).toHaveText(['API URL', '工具', '状态']);
		await expect(connector.getByRole('button', { name: '使用 API 令牌连接' })).toHaveCount(0);
		await expect(connector.locator('.extension-connector-address > span')).toHaveText(['https://api.github.com']);
		const copyMcp = connector.getByRole('button', { name: '复制 MCP URL' });
		await expect(copyMcp).toHaveCount(0);
		const copy = connector.getByRole('button', { name: '复制 API URL' });
		await expect(copy).toBeEnabled();
		await copy.hover();
		await expect(copy).toHaveCSS('width', '28px');
		await expect(copy).toHaveCSS('height', '28px');
		await expect(copy).toHaveCSS('background-clip', 'content-box');
		const hoverSize = await copy.evaluate(button => {
			const style = getComputedStyle(button);
			return {
				width: button.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
				height: button.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
			};
		});
		expect(hoverSize).toEqual({ width: 24, height: 24 });
		await expect(copy.locator('[data-ash-icon-id="copy"]')).toHaveCSS('font-size', '16px');
		const toolDetails = connector.locator('.extension-connector-tools details');
		const toolCount = toolDetails.locator('summary');
		const toolList = toolDetails.locator('div');
		await expect(toolCount).toHaveText('16 个工具');
		await expect(toolCount.locator('.ash-icon-chevron-right-compact')).toHaveCSS('font-size', '12px');
		await expect(toolCount).toHaveCSS('border-radius', '6px');
		await expect(toolList).toBeHidden();
		const disclosure = connector.getByRole('button', { name: 'GitHub 连接器详情' });
		await expect(disclosure.locator('.ash-icon-chevron-down-compact')).toHaveCSS('font-size', '12px');
		for (const scheme of ['light', 'dark'] as const) {
			await workbench.setAppearance(application, scheme, page);
			await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', scheme);
			await copy.hover();
			await expect(connect).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
			const restingBackground = await connect.evaluate(button => getComputedStyle(button).backgroundColor);
			const { hoverBackground, hoverDifference, restingDifference } = await copy.evaluate((button, restingBackground) => {
				const card = button.closest('.extension-connector')!;
				const context = document.createElement('canvas').getContext('2d')!;
				const hoverBackground = getComputedStyle(button).backgroundColor;
				// Composite both button states over the card, including translucent theme colors.
				context.fillStyle = getComputedStyle(card).backgroundColor;
				context.fillRect(0, 0, 3, 1);
				context.fillStyle = restingBackground;
				context.fillRect(1, 0, 1, 1);
				context.fillStyle = hoverBackground;
				context.fillRect(2, 0, 1, 1);
				const colors = context.getImageData(0, 0, 3, 1).data;
				const restingDifference = Math.max(...[0, 1, 2].map(channel => Math.abs(colors[channel] - colors[channel + 4])));
				const hoverDifference = Math.max(...[0, 1, 2].map(channel => Math.abs(colors[channel] - colors[channel + 8])));
				return { hoverBackground, hoverDifference, restingDifference };
			}, restingBackground);
			expect(restingDifference).toBeGreaterThanOrEqual(10);
			expect(hoverDifference).toBeGreaterThanOrEqual(20);
			expect(hoverDifference - restingDifference).toBeGreaterThanOrEqual(8);
			for (const control of [connect, disclosure, toolCount]) {
				await control.hover();
				await expect(control).toHaveCSS('background-color', hoverBackground);
			}
			await expect(connect).toHaveCSS('background-color', restingBackground);
		}
		await copy.press('Tab');
		await expect(toolCount).toBeFocused();
		await expect(toolCount).toHaveCSS('outline-style', 'solid');
		await toolCount.click();
		await expect(toolList).toBeVisible();
		await toolCount.press('Space');
		await expect(toolList).toBeHidden();
		await expect(connector.locator('.extension-connector-tools')).toContainText('github_pr_checks');
		await expect(connector.locator('.extension-connector-tools')).toContainText('github_issue_create');
		await expect(connector.locator('.extension-connector-account')).toHaveText('待登录');
		await connector.getByText('GitHub', { exact: true }).click();
		await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
		await expect(disclosure.locator('.ash-icon-chevron-right-compact')).toHaveCSS('font-size', '12px');
		await expect(connector.locator('dl')).toBeHidden();
		await disclosure.press('Space');
		await expect(connector.locator('dl')).toBeVisible();
		await detail.getByRole('tab', { name: '功能' }).press('Enter');
		await expect(detail.getByRole('tabpanel')).toContainText('github.api.v2');
		await detail.getByRole('tab', { name: '权限', exact: true }).click();
		const permissions = detail.getByRole('tabpanel', { name: '权限' });
		const writes = permissions.getByRole('region', { name: '写入工具' });
		const reads = permissions.getByRole('region', { name: '只读工具' });
		await expect(writes.getByRole('toolbar')).toHaveCount(4);
		await expect(reads.getByRole('toolbar')).toHaveCount(12);
		const create = writes.getByRole('toolbar', { name: '创建议题' });
		await expect(create.getByRole('button', { name: '每次询问' })).toHaveAttribute('aria-pressed', 'true');
		const readToggle = reads.getByRole('button', { name: '只读工具', exact: true });
		await readToggle.hover();
		expect((await readToggle.boundingBox())!.x).toBe((await reads.locator('.plugin-tool-list').boundingBox())!.x);
		const details = writes.getByRole('button', { name: '查看“创建议题”的详情' });
		await expect(details.locator('.ash-icon')).toHaveCSS('font-size', '12px');
		const tool = writes.locator('.plugin-tool-row').filter({ has: page.getByRole('toolbar', { name: '创建议题' }) });
		const fields = tool.locator('.plugin-tool-fields');
		const description = tool.locator('.plugin-tool-description');
		await expect(fields).toBeHidden();
		await expect(description).toHaveCSS('white-space', 'nowrap');
		await details.click();
		await expect(details).toHaveAttribute('aria-expanded', 'true');
		await expect(details.locator('.ash-icon')).toHaveCSS('font-size', '12px');
		await expect(fields.getByText('github_issue_create', { exact: true })).toBeVisible();
		await expect(fields.getByText('输入参数', { exact: true })).toBeVisible();
		const labels = fields.locator('.plugin-tool-inputs > div').filter({ hasText: 'labels' });
		await expect(labels.locator('em')).toHaveText('array');
		await expect(labels.getByText('必填', { exact: true })).toBeVisible();
		await expect(description).toContainText('使用查看仓库时返回的账号 ID');
		await expect(fields.locator('.plugin-tool-inputs')).toContainText('仓库所属的用户或组织');
		await expect(description).toHaveCSS('white-space', 'pre-wrap');
		const schema = fields.locator('summary');
		await expect(schema).toHaveText('原始 Schema');
		await expect(fields.locator('pre')).toBeHidden();
		await schema.press('Enter');
		await expect(fields.locator('pre')).toBeVisible();
		await expect(fields.locator('pre')).toContainText('"additionalProperties": false');
		await schema.click();
		await expect(fields.locator('pre')).toBeHidden();
		await tool.locator('.plugin-tool-name').click();
		await expect(fields).toBeHidden();
		await expect(description).toHaveCSS('white-space', 'nowrap');
		await description.click();
		await expect(fields).toBeVisible();
		await create.getByRole('button', { name: '每次询问' }).press('ArrowRight');
		const disable = create.getByRole('button', { name: '禁用' });
		await expect(disable).toBeFocused();
		await disable.press('Space');
		await expect(create.getByRole('button', { name: '禁用' })).toHaveAttribute('aria-pressed', 'true');
		await expect(writes.getByRole('button', { name: '部分不同' })).toBeVisible();
		await expect(disable).toBeFocused();
		await expect(fields).toBeVisible();
		await details.press('Space');
		await expect(details).toHaveAttribute('aria-expanded', 'false');
		await expect(fields).toBeHidden();
		await writes.getByRole('button', { name: '写入工具' }).click();
		await expect(create).toBeHidden();
		await reads.locator('.plugin-tool-batch').click();
		await page.getByRole('menuitemradio', { name: '始终允许' }).click();
		await expect(reads.locator('[aria-pressed="true"][aria-label="始终允许"]')).toHaveCount(12);
		await detail.getByRole('tab', { name: '概览' }).click();
		await expect(overview).toBeVisible();
		await expect(toolCount).toHaveText('15 个工具');
		await expect(connector.locator('.extension-connector-tools')).not.toContainText('github_issue_create');
		await expect(connector.locator('.extension-connector-tools')).toContainText('github_issue_update');
		await disclosure.click();
		await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
		await toggle.press('Space');
		await expect(toggle).not.toBeChecked();
		await expect(connector.locator('.extension-connector-tools')).toHaveText('启用插件后即可使用工具。');
		await expect(toggle).toBeFocused();
		await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
		await expect(connector.locator('dt')).toHaveText(['API URL', '工具', '状态']);
		await page.getByRole('button', { name: '返回插件' }).click();
		await expect(row).toBeFocused();
		await expect(row).not.toContainText('已禁用');

		const restarted = await reloadWorkbench('quit');
		page = await restarted.workbench.openAgentsWindow(target.kind);
		const restartedRow = await openPlugins(page);
		await restartedRow.click();
		toggle = page.getByRole('switch', { name: '启用扩展' });
		await expect(toggle).not.toBeChecked();
		await toggle.press('Space');
		await expect(toggle).toBeChecked();
		await page.getByRole('tab', { name: '权限', exact: true }).click();
		await expect(page.getByRole('toolbar', { name: '创建议题' }).getByRole('button', { name: '禁用' })).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByRole('region', { name: '只读工具' }).locator('[aria-pressed="true"][aria-label="始终允许"]')).toHaveCount(12);
		const disabledDetails = page.getByRole('button', { name: '查看“创建议题”的详情' });
		await expect(disabledDetails).toHaveAttribute('aria-expanded', 'false');
		await disabledDetails.press('Enter');
		await expect(page.locator('.plugin-tool-fields summary')).toBeVisible();
		await page.getByRole('tab', { name: '技能', exact: true }).click();
		const skills = page.getByRole('tabpanel', { name: '技能' });
		await expect(skills.getByRole('article')).toHaveCount(1);
		const workflow = skills.getByRole('button', { name: 'github-workflow', exact: true });
		await expect(workflow).toContainText('查看 GitHub 议题、拉取请求和 CI 检查结果');
		await expect(workflow.locator(':scope > [data-ash-icon-id="skill"]')).toHaveCSS('border-width', '0px');
		await expect(skills.getByRole('article')).toHaveCSS('border-width', '0px');
		await expect(workflow.locator('[data-ash-icon-id="skill"]')).toHaveCSS('width', '32px');
		const openWorkflow = skills.getByRole('toolbar', { name: 'github-workflow' }).getByRole('button', { name: '查看“github-workflow”的详情' });
		await expect(openWorkflow.locator('[data-ash-icon-id="arrow-right"]')).toBeVisible();
		await workflow.hover();
		await openWorkflow.hover();
		await expect(openWorkflow).not.toHaveCSS('background-color', await workflow.evaluate(row => getComputedStyle(row).backgroundColor));
		await expect(workflow.locator('.ash-customize-row-metadata')).toHaveCount(0);
		await openWorkflow.click();
		await expect(page.getByRole('heading', { name: 'github-workflow', exact: true })).toBeVisible();
		const skillInfo = page.locator('.ash-customize-resource-details:visible .extension-detail-info');
		await expect(skillInfo.locator('.extension-info-developer > span')).toHaveText(['Ash', '已验证']);
		await expect(skillInfo.getByText('ash.github-workflow', { exact: true })).toBeVisible();
		await expect(page.getByRole('switch', { name: '启用技能' })).toBeVisible();
		await page.getByRole('tab', { name: '说明', exact: true }).click();
		await expect(page.getByRole('tabpanel', { name: '说明' })).toContainText('GitHub workflow');
		await page.getByRole('button', { name: '返回插件' }).click();
		await expect(restartedRow).toBeVisible();
	});
});

test('Sessions Settings uses Chinese labels and localized Hooks controls', async ({ target, workbench, restartWorkbench }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	let originalPage = workbench.page;
	await originalPage.keyboard.press('ControlOrMeta+,');
	let editor = originalPage.locator('.ash-settings-editor');
	await editor.locator('[data-settings-category-id="display-language"]').click();
	const language = editor.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
	await language.click();
	await originalPage.keyboard.press('End');
	await originalPage.keyboard.press('Enter');
	await expect(language).toHaveText('简体中文');
	({ workbench } = await restartWorkbench());
	originalPage = workbench.page;
	await originalPage.keyboard.press('ControlOrMeta+,');
	editor = originalPage.locator('.ash-settings-editor');
	const chatGroup = editor.locator('[data-settings-group-id="agents"]');
	await expect(chatGroup).toHaveText('聊天');
	await chatGroup.click();
	await expect(editor.locator('[data-settings-category-id="agents"]')).toHaveText('智能体');
	await editor.locator('[data-settings-category-id="agents"]').click();
	await expect(editor.getByRole('button', { name: /^顾问模型：/u })).toBeVisible();
	await originalPage.locator('.ash-modal-editor-close').click();
	const page = await workbench.openAgentsWindow(target.kind);
	const settings = await openSettings(page, '设置');
	await sessionsSettingsNavigation(settings).getByRole('button', { name: '智能体', exact: true }).click();
	await expect(settings.getByRole('button', { name: /^顾问模型：/u })).toBeVisible();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: '钩子', exact: true }).click();
	await expect(settings.getByRole('heading', { name: '钩子', exact: true, level: 1 })).toBeVisible();
	await expect(page.locator('.ash-sessions-settings-toolbar').getByRole('tablist', { name: '配置范围' }).getByRole('tab', { name: '全局' })).toHaveAttribute('aria-selected', 'true');
	const search = settings.getByRole('searchbox', { name: '搜索事件、钩子、命令或路径' });
	await search.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/全局[\s\S]*按空格可修改该条钩子的设置/u);
	await page.keyboard.press('Escape');
	await expect(search).toBeFocused();
	await search.press('Escape');
	await expect(settings).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.chat.configure.skills');
	await page.locator('.ash-customize').getByRole('tab', { name: '我的', exact: true }).click();
	await page.getByRole('toolbar', { name: '自定义操作' }).getByRole('button', { name: '添加', exact: true }).press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/打开“添加”并选择“添加连接”/u);
});


test('Sessions and Workbench Settings write to the same user settings JSON', async ({ target, workbench, runningApplication }) => {
	if (target.kind === 'electron' && process.platform === 'darwin') await useCustomMenus(workbench.page);
	await workbench.page.keyboard.press('ControlOrMeta+,');
	const sharedSettings = workbench.page.locator('.ash-settings-editor');
	await expect(sharedSettings).toBeVisible();
	await expect(sharedSettings.getByRole('searchbox')).toBeFocused();
	await sharedSettings.getByRole('searchbox').fill('workbench.activityBar.badges');
	const badges = sharedSettings.locator('[data-settings-item-id="workbench.activityBar.badges"]').getByRole('switch');
	await expect(badges).toBeChecked();
	await badges.press('Space');
	await expect(badges).not.toBeChecked();
	await expect(badges).toBeEnabled();
	await workbench.page.locator('.ash-modal-editor-close').click();
	await expect(sharedSettings).toHaveCount(0);
	const page = await workbench.openAgentsWindow(target.kind);
	const settings = await openSettings(page);
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
	const followReplies = settings.locator('[data-settings-item-id="chat.autoFollowReplies"]').getByRole('switch');
	await expect(followReplies).toBeChecked();
	await followReplies.press('Space');
	await expect(followReplies).not.toBeChecked();
	await expect(followReplies).toBeEnabled();
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App' }).click();
	await expect(settings).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.openSettingsJson');
	const settingsJson = page.getByRole('tabpanel', { name: 'User Settings (JSON)', exact: true });
	await new Editor(settingsJson).waitForEditorContents(source => source.includes('"workbench.activityBar.badges": false') && source.includes('"chat.autoFollowReplies": false'));
	expect(runningApplication.diagnostics.consoleErrors.filter(message => message.startsWith('Code editor contribution failed'))).toEqual([]);
	expect(runningApplication.diagnostics.errors).toEqual([]);
});

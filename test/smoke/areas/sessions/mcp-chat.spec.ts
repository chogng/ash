import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, ElectronApplication, Page } from '@playwright/test';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { pluginFixture, expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { customizeSidebar } from '../../../automation/sidebar.js';
import { Workbench } from '../../../automation/workbench.js';

test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'en' } });

async function createReader(directory: string, plugin = reader) {
	const root = join(directory, 'notes');
	await mkdir(root, { recursive: true });
	await writeFile(join(root, 'reader.cjs'), await readFile(join(import.meta.dirname, 'archiveReader.cjs')), { mode: 0o755 });
	await writeFile(join(root, 'reader.json'), JSON.stringify({ transport: { type: 'stdio', executable: 'reader.cjs' } }));
	await writeFile(join(root, 'plugin.json'), pluginFixture({
		id: plugin.id, displayName: plugin.title, version: '1.0.0',
		description: 'Read a saved notebook.', uiTargets: ['agents'], metadata: { 'ash/icon': 'book' },
		compatibility: { ash: '>=0.1.0' }, permissions: [{ type: 'process', executable: 'reader.cjs' }],
		contributions: { mcpServers: [{ id: 'chat-archive', definition: 'reader.json' }] },
	}));
}

const newChat = (page: Page) => page.locator('[data-action-id="sessions.newSession"] button');
const note = (page: Page) => page.getByText('Imported note', { exact: true }).filter({ visible: true });
const project = (page: Page) => page.getByText('Imported notebook', { exact: true });

const reader = { folder: 'notes', id: 'local/notes', title: 'Notes reader', executable: 'reader.cjs', action: 'Open Notes reader' };
const connected = { folder: 'demo', id: 'ash/connected-chat-example', title: 'Connected Echo', executable: 'mcp/server.cjs', action: 'New Chat with Connected Echo' };

async function details(page: Page, plugin: typeof reader) {
	await new Workbench(page).quickaccess.runCommand('ash.extensions.manageLocal');
	await page.locator('.ash-customize-grid').getByRole('button', { name: plugin.title, exact: true }).click();
	return page.locator('.ash-customize-resource-details:visible').filter({ has: page.getByRole('heading', { name: plugin.title, exact: true }) });
}

async function openNote(page: Page) {
	await expect(project(page)).toBeVisible();
	if (!await note(page).count()) await project(page).click();
	await note(page).click();
	const view = page.locator('.ash-extension-chat-widget:visible');
	await expect(view).toContainText('The exported note was received over stdio.');
	await expect(view.locator('.ash-chat-input-part:visible')).toHaveCount(0);
	return view;
}

async function install(application: Browser | ElectronApplication, workbench: Workbench, plugin: typeof reader) {
	await workbench.quickaccess.runCommand('ash.extensions.installLocal');
	const input = workbench.page.getByRole('dialog', { name: 'Install extension from workspace', exact: true }).getByRole('textbox');
	await input.fill(plugin.folder);
	const installed = await workbench.dialogs.expectMessage(application, 'Information', () => input.press('Enter'));
	expect(installed.message).toContain('Installed ' + plugin.id + ' ');
}

async function grant(page: Page, plugin: typeof reader) {
	await newChat(page).click({ button: 'right' });
	await expect(page.getByText(plugin.action, { exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const editor = await details(page, plugin);
	await editor.getByRole('button', { name: 'Grant permissions', exact: true }).click();
	const approval = page.getByRole('dialog').filter({ hasText: plugin.id });
	await expect(approval).toContainText(plugin.executable);
	await approval.getByRole('button', { name: 'Grant permissions', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Revoke permissions', exact: true })).toBeVisible();
	await expect(editor).toHaveAttribute('aria-busy', 'false');
	if (!await editor.getByRole('switch').isChecked()) await editor.getByRole('switch').press('Space');
	await expect(editor.getByRole('switch')).toBeChecked();
	await expect(editor).toHaveAttribute('aria-busy', 'false');
	return editor;
}

test('a local MCP reader imports a conversation, restores it after window close and retires on uninstall', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace, target }) => {
	test.skip(process.platform === 'win32', 'This fixture uses an executable Node shebang.');
	await createReader(testWorkspace.directory);
	await install(application, workbench, reader);
	let page = await workbench.openAgentsWindow(target.kind, 'chat');
	const readerEditor = await grant(page, reader);
	await expect(readerEditor).toContainText('Read a saved notebook.');
	await newChat(page).click();
	await expect(page.locator('.ash-native-chat-widget:visible')).toBeVisible();
	await newChat(page).click({ button: 'right' });
	const importHistory = page.getByText('Import Notes reader history…', { exact: true });
	await expect(importHistory).toBeVisible();
	const [chooser] = await Promise.all([page.waitForEvent('filechooser'), importHistory.click()]);
	await chooser.setFiles({
		name: 'notes.json', mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify({ text: 'The exported note was received over stdio.' })),
	});
	const dialog = page.getByRole('dialog').filter({ hasText: 'Import history with Notes reader?' });
	await dialog.getByRole('button', { name: 'Import', exact: true }).click();
	const view = await openNote(page);
	await view.getByRole('button', { name: 'Open Notes reader', exact: true }).click();
	await expect(page.getByRole('dialog')).toContainText('https://example.org/notes/entry');
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();

	page = await workbench.reopenAgentsWindow(application, page);
	await openNote(page);
	const editor = await details(page, reader);
	await editor.getByRole('switch').press('Space');
	await expect(editor.getByRole('switch')).not.toBeChecked();
	await expect(editor).toHaveAttribute('aria-busy', 'false');
	await editor.getByRole('button', { name: 'Revoke permissions', exact: true }).press('Enter');
	await page.getByRole('dialog').getByRole('button', { name: 'Revoke permissions', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Grant permissions', exact: true })).toBeVisible();
	await expect(editor).toHaveAttribute('aria-busy', 'false');
	const more = editor.getByRole('button', { name: 'More Actions', exact: true });
	await more.click();
	await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(more).toBeHidden();
	await newChat(page).click();
	await expect(page.locator('.ash-native-chat-widget:visible')).toBeVisible();
	await expect(project(page)).toHaveCount(0);
	await newChat(page).click({ button: 'right' });
	await expect(page.getByText('Open Notes reader', { exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

async function continueEcho(workbench: Workbench, application: Browser | ElectronApplication, page: Page) {
	const send = async (text: string) => {
		const group = page.getByText('Connected project', { exact: true });
		await expect(group).toBeVisible();
		const row = page.getByText('Connected conversation', { exact: true }).filter({ visible: true }).first();
		if (!await row.isVisible()) await group.click();
		await row.click();
		const view = page.locator('.ash-extension-chat-widget:visible');
		await expect(view).toContainText('History from the connected MCP service.');
		await view.locator('.stanza-editor-input').first().focus();
		await page.keyboard.type(text);
		await page.keyboard.press('Enter');
		await expect(view).toContainText('Connected reply — ' + text);
		return view;
	};
	await send('First turn');
	page = await workbench.reopenAgentsWindow(application, page);
	const restored = await send('Second turn');
	await expect(restored).toContainText('Connected reply — First turn');
	return page;
}

test('a local connector restores its project and continues a native MCP chat without an editor extension', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace, target }) => {
	test.skip(process.platform === 'win32', 'This fixture uses an executable Node shebang.');
	await cp('examples/extensions/connected-chat', join(testWorkspace.directory, connected.folder), {
		recursive: true, filter: path => !path.endsWith('.DS_Store') && !path.endsWith('BUILD.bazel'),
	});
	await install(application, workbench, connected);
	let page = await workbench.openAgentsWindow(target.kind, 'chat');
	await grant(page, connected);
	await newChat(page).click();
	const connect = async () => {
		await newChat(page).click({ button: 'right' });
		await page.getByText(connected.action, { exact: true }).click();
		return page.getByRole('dialog', { name: 'Demo account', exact: true });
	};
	await (await connect()).getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page.getByText('Connected project', { exact: true })).toHaveCount(0);
	const account = await connect();
	await account.getByRole('button', { name: 'Connect with API token', exact: true }).click();
	for (const field of ['Account ID', 'Account name', 'API token']) {
		await account.getByPlaceholder(field, { exact: true }).fill('demo');
	}
	await account.getByRole('button', { name: 'Connect', exact: true }).click();
	page = await continueEcho(workbench, application, page);
	const editor = await details(page, connected);
	await editor.getByRole('switch').press('Space');
	await expect(editor.getByRole('switch')).not.toBeChecked();
	await newChat(page).click();
	await expect(page.getByText('Connected project', { exact: true })).toHaveCount(0);
	await expect(page.locator('.ash-extension-chat-widget')).toHaveCount(0);
});

test.describe('Signed standalone MCP chat', () => {
	test.use({
		backendFixture: async ({ testWorkspace }, use) => {
			const executable = connected.executable;
			const definition = 'mcp/session.json';
			const registry = await SignedExtensionRegistry.createPlugin(join(testWorkspace.directory, 'registry'), 'echo', {
				version: '1.0.0', displayName: connected.title, description: 'Read and reply to offline example conversations.',
				license: 'MIT', uiTargets: ['agents'], capabilities: [
					{ kind: 'mcp', id: 'chat-session', path: definition },
					{ kind: 'skill', id: 'echo', path: 'skills/echo' },
				],
			}, new Map([
				[definition, Buffer.from(JSON.stringify({ schemaVersion: 1, transport: 'stdio', command: executable, args: [] }))],
				['skills/echo/SKILL.md', Buffer.from("---\nname: echo\ndescription: Echo.\nmetadata:\n  ash-view: '2'\n---\nReview conversations.\n")],
				['skills/echo/assets/view.json', Buffer.from(JSON.stringify({
					version: 2, icon: 'book', blocks: [
						{ type: 'heading', text: 'Echo dashboard' },
						{ type: 'text', text: 'Explore messages.' },
						{ type: 'button', action: 'chat.draft', label: 'Start chat' },
					],
				}))],
				[executable, await readFile(join('examples/extensions/connected-chat', executable))],
			]), new Set([executable]));
			try { await use(registry); } finally { await registry.close(); }
		},
	});

	test('a marketplace plugin supplies projects, history and replies without a desktop adapter', { tag: '@electron-app-server' }, async ({ application, workbench, target }) => {
		test.skip(process.platform === 'win32', 'This fixture uses an executable Node shebang.');
		let page = await workbench.openAgentsWindow(target.kind, 'chat');
		const customize = (page: Page) => page.locator('[data-action-id="sessions.open.customize"] button');
		const panel = (page: Page) => page.locator('.ash-customize-resource-details:visible');
		await expect(page.getByText('Connected project', { exact: true })).toHaveCount(0);
		await customize(page).click();
		await page.locator('.ash-customize').getByRole('tab', { name: 'Discover', exact: true }).click();
		await page.locator('.ash-customize').locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
		await page.locator('.ash-customize').getByRole('button', { name: connected.title, exact: true }).click();
		await panel(page).getByRole('button', { name: 'Install', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Install', exact: true }).click();
		await expect(panel(page).getByRole('button', { name: 'More Actions', exact: true })).toBeVisible();
		await newChat(page).click();
		const dashboard = '[data-action-id^="sessions.workbench."] button';
		await page.locator(dashboard).click();
		await expect(page.getByRole('heading', { name: 'Echo dashboard' })).toBeVisible();
		await newChat(page).click();
		page = await continueEcho(workbench, application, page);
		await new Workbench(page).quickaccess.runCommand('ash.extensions.manageLocal');
		await page.locator('.ash-customize-row').filter({ hasText: connected.title }).click();
		await panel(page).getByRole('button', { name: 'More Actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
		await expect(panel(page).getByRole('button', { name: 'Install', exact: true })).toBeVisible();
		await newChat(page).click();
		await expect(page.locator('.ash-native-chat-widget:visible')).toBeVisible();
		await expect(page.getByText('Connected project', { exact: true })).toHaveCount(0);
		await expect(page.locator('.ash-extension-chat-widget')).toHaveCount(0);
		await expect(page.locator(dashboard)).toHaveCount(0);
	});
});

test('An enabled plugin contributes a pinnable Chat view and prepares editable drafts', { tag: '@electron-app-server' }, async ({ application, workbench, testWorkspace, target }) => {
	test.skip(process.platform === 'win32', 'This fixture uses an executable Node shebang.');
	if (!('windows' in application)) throw new Error('Expected Electron');
	const atlas = { ...reader, id: 'local/atlas', title: 'Atlas' };
	await createReader(testWorkspace.directory, atlas);
	const folder = join(testWorkspace.directory, atlas.folder, 'skills', 'atlas');
	await mkdir(join(folder, 'assets'), { recursive: true });
	await writeFile(join(folder, 'SKILL.md'), "---\nname: atlas\ndescription: Analyze measurements.\nmetadata:\n  ash-workbench: '1'\n---\nUse only selected data.\n");
	const filePicker = { kind: 'file', label: 'Data', extensions: ['csv', 'tsv'] };
	await writeFile(join(folder, 'assets', 'workbench.json'), JSON.stringify({
		version: 1, icon: 'book', headline: 'Explore the archive', description: 'Review local data.',
		tasks: [
			{ label: 'Choose dataset…', hint: 'CSV or TSV', prompt: 'Review this file.', picks: [filePicker] },
			{ label: 'Find papers', hint: 'Search by topic.', prompt: 'Find papers.', query: 'Research topic or DOI' },
			{ label: 'Choose report folder…', hint: 'Folder and dataset', prompt: 'Compare reports.', picks: [{ kind: 'folder', label: 'Report' }, filePicker] },
		],
	}));
	await install(application, workbench, atlas);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const chat = page.locator('.ash-native-chat-widget:visible');
	const action = '[data-action-id="sessions.workbench.local%2Fatlas"] button';
	const trigger = page.locator(action);
	const view = page.locator('[data-custom-view-id="sessions.workbench.local%2Fatlas"]:visible');
	await expect(chat).toBeVisible();
	await expect(trigger).toHaveCount(0);
	await grant(page, atlas);
	await newChat(page).click();
	await expect(workbench.page.locator(action)).toHaveCount(0);
	await expect(trigger).toBeVisible();
	const dialog = await customizeSidebar(page);
	await dialog.getByRole('button', { name: 'Unpin Atlas from Sidebar' }).click();
	await page.keyboard.press('Escape');
	await expect(trigger).toHaveCount(0);
	await (await customizeSidebar(page)).getByRole('button', { name: 'Pin Atlas to Sidebar' }).click();
	await page.keyboard.press('Escape');
	await trigger.click();
	await expect(view.getByRole('heading', { name: 'Atlas', exact: true })).toBeVisible();
	await expect(chat).toHaveCount(0);
	const editor = new Editor(chat);
	await view.getByRole('button', { name: 'Start chat' }).click();
	await editor.waitForEditorContents(text => text.trim() === '$atlas');
	await trigger.click();
	const window = new Workbench(page);
	await window.switchAgentWindowMode('code');
	await expect(trigger).toHaveCount(0);
	await expect(view).toHaveCount(0);
	await window.switchAgentWindowMode('chat');
	await trigger.press('Enter');
	const first = view.getByRole('button', { name: 'Choose dataset…' });
	const file = join(testWorkspace.directory, 'solar data.csv');
	await writeFile(file, 'x,y\n1,2\n');
	await application.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		let cancel = true;
		dialog.showOpenDialog = async () => {
			if (cancel) {
				cancel = false;
				return { canceled: true, filePaths: [] };
			}
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		};
	}, file);
	await first.click();
	await expect(view.locator('.ash-plugin-view')).not.toHaveAttribute('aria-busy', 'true');
	await first.click();
	await editor.waitForEditorContents(text => text.includes('$atlas') && text.replaceAll('\n', '').includes(file));
	await expect(trigger).toBeVisible();
	await trigger.click();
	await view.getByRole('button', { name: 'Find papers' }).click();
	const query = view.getByPlaceholder('Research topic or DOI');
	await expect(view.getByRole('button', { name: 'Create draft' })).toBeDisabled();
	await query.fill('solar irradiance');
	await query.press('Enter');
	await editor.waitForEditorContents(text => text.includes('$atlas') && text.replaceAll('\n', '').includes('solar irradiance') && !text.includes('solar data.csv'));
	await trigger.click();
	const report = join(testWorkspace.directory, 'atlas-report');
	await mkdir(report);
	await application.evaluate(({ dialog }, paths) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = async () => {
			const path = paths.shift()!;
			if (!paths.length) dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		};
	}, [report, file]);
	await view.getByRole('button', { name: 'Choose report folder…' }).click();
	await editor.waitForEditorContents(text => [report, file, '$atlas'].every(value => text.replaceAll('\n', '').includes(value)));
	const plugin = await details(page, atlas);
	await plugin.getByRole('switch').press('Space');
	await expect(plugin.getByRole('switch')).not.toBeChecked();
	await newChat(page).click();
	await expect(chat.getByRole('button', { name: 'Write', exact: true })).toBeVisible();
	await expect(trigger).toHaveCount(0);
});

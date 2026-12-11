import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../automation/test.js';
import { launchElectron, type ElectronLaunchResult } from '../../../automation/playwrightElectron.js';
import { Workbench } from '../../../automation/workbench.js';
import type { ISandboxGlobals } from '../../../../src/ash/base/parts/sandbox/electron-browser/sandboxTypes.js';
import type { Page } from '@playwright/test';
import { URI } from '../../../../src/ash/base/common/uri.js';


function records(directory: string): readonly { resource: string; content: string; }[] {
	const database = new DatabaseSync(join(directory, 'profile', 'state.sqlite3'), { readOnly: true });
	try { return database.prepare('SELECT resource, content FROM backup_contents WHERE client_id = ?').all('ash-editor') as { resource: string; content: string; }[]; }
	finally { database.close(); }
}

async function profile(locale = 'en'): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), 'ash-backup-'));
	await mkdir(join(directory, 'profile'), { recursive: true });
	await writeFile(join(directory, 'profile', 'settings.json'), JSON.stringify({ 'window.restoreWindows': 'none', 'workbench.startupEditor': 'none', 'workbench.locale': locale }));
	return directory;
}

async function recoveredWindow(desktop: ElectronLaunchResult, text: string): Promise<Workbench> {
	await expect.poll(async () => {
		for (const page of desktop.application.windows()) {
			if (await page.locator('[data-part="editor"] .stanza-editor').filter({ hasText: text }).count()) return true;
		}
		return false;
	}, { timeout: 30_000, message: 'backend catalog reopens the window with unsaved content' }).toBe(true);
	const pages = desktop.application.windows();
	for (const page of pages) {
		if (await page.locator('[data-part="editor"] .stanza-editor').filter({ hasText: text }).count()) {
			const workbench = new Workbench(page);
			await workbench.waitForReady();
			return workbench;
		}
	}
	throw new Error('Recovered editor window disappeared');
}

test('Desktop restores an unsaved file from shared storage despite window restore none and clears it after saving', { tag: ['@electron-app-server'] }, async ({ testWorkspace }) => {
	test.setTimeout(120_000);
	const directory = await profile();
	let desktop: ElectronLaunchResult | undefined;
	try {
		desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory, workspaceDirectory: testWorkspace.directory, workspacePermissions: 'development' });
		const page = desktop.driver.workbench.page;
		const row = page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.ts' });
		await expect(row).toHaveCount(1);
		await row.click();
		const input = page.locator('[data-part="editor"] .stanza-editor-input');
		await input.focus();
		await input.press('ControlOrMeta+A');
		await input.type('const sharedRecovery = 42;');
		await expect.poll(() => records(directory).some(record => JSON.parse(record.content).content === 'const sharedRecovery = 42;')).toBe(true);
		expect(await readFile(testWorkspace.file, 'utf8')).toBe('const value = 1;\n');
		// The launcher destroys windows without a save/revert handshake, then stops the backend.
		await test.step('Stop the first application and its backend', () => desktop!.close());
		desktop = undefined;
		desktop = await test.step('Start a replacement application with the same profile', () => launchElectron({ appServerMode: 'required', userDataDirectory: directory }));
		const recovered = await recoveredWindow(desktop, 'const sharedRecovery = 42;');
		await expect(recovered.page.locator('.ash-tab').filter({ hasText: 'main.ts' })).toHaveAttribute('data-state', 'dirty');
		await recovered.page.locator('[data-part="editor"] .stanza-editor-input').press('ControlOrMeta+S');
		await expect.poll(() => readFile(testWorkspace.file, 'utf8')).toBe('const sharedRecovery = 42;');
		await expect.poll(() => records(directory)).toEqual([]);
		expect(desktop.application.windows()).toHaveLength(2);
	} finally { try { await desktop?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10 }); } }
});

test('Explorer moves a dirty file draft to the new URI and discards it after confirmed deletion', { tag: ['@electron-app-server'] }, async ({ testWorkspace }) => {
	test.setTimeout(120_000);
	const directory = await profile('zh-CN');
	let desktop: ElectronLaunchResult | undefined;
	try {
		desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory, workspaceDirectory: testWorkspace.directory, workspacePermissions: 'development' });
		const { application } = desktop;
		const workbench = desktop.driver.workbench;
		const page = workbench.page;
		const explorer = page.locator('.ash-explorer');
		const source = explorer.getByRole('treeitem', { name: 'main.ts', exact: true });
		await source.click();
		const input = page.locator('[data-part="editor"] .stanza-editor-input');
		await input.focus();
		await input.press('ControlOrMeta+A');
		const draft = 'const movedDraft = 42;';
		await input.type(draft);
		await expect.poll(() => records(directory).map(record => JSON.parse(record.content).content)).toEqual([draft]);
		await workbench.menus.select(application, () => source.click({ button: 'right' }), ['重命名']);
		const renameInput = page.getByRole('dialog', { name: '重命名', exact: true }).getByRole('textbox');
		await renameInput.fill('renamed.ts');
		await renameInput.press('Enter');
		await expect(source).toHaveCount(0);
		const renamed = explorer.getByRole('treeitem', { name: 'renamed.ts', exact: true });
		await expect(renamed).toBeVisible();
		const tab = page.locator('.ash-tab').filter({ hasText: 'renamed.ts' });
		await expect(tab).toHaveAttribute('data-state', 'dirty');
		const target = join(testWorkspace.directory, 'renamed.ts');
		await expect.poll(() => records(directory).map(record => [URI.parse(record.resource).fsPath.toLowerCase(), JSON.parse(record.content).content])).toEqual([[target.toLowerCase(), draft]]);
		expect(await readFile(target, 'utf8')).toBe('const value = 1;\n');
		await input.press('ControlOrMeta+S');
		await expect.poll(() => readFile(target, 'utf8')).toBe(draft);
		await input.press('End');
		await input.type(' // discard');
		await expect.poll(() => records(directory).map(record => JSON.parse(record.content).content)).toEqual([draft + ' // discard']);
		const confirmation = await workbench.dialogs.confirm(application, '确认', '永久删除',
			() => workbench.menus.select(application, () => renamed.click({ button: 'right' }), ['永久删除']));
		expect(confirmation.detail).toBe('选中的文件包含未保存的更改。删除文件会丢弃这些更改。');
		await expect(tab).toHaveCount(0);
		await expect(renamed).toHaveCount(0);
		await expect.poll(() => records(directory)).toEqual([]);
	} finally { try { await desktop?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10 }); } }
});

for (const locale of ['en', 'zh-CN']) {
	test(`Desktop reopens an empty workspace with its untitled draft exactly once after backend restart in ${locale}`, async () => {
		test.setTimeout(120_000);
		const directory = await profile(locale);
		let desktop: ElectronLaunchResult | undefined;
		try {
			desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory });
			const page = desktop.driver.workbench.page;
			await page.keyboard.press('ControlOrMeta+N');
			await page.locator('[data-part="editor"] .stanza-editor-input').focus();
			await page.keyboard.type('unsaved empty workspace draft');
			await expect.poll(() => records(directory).some(record => JSON.parse(record.content).content === 'unsaved empty workspace draft')).toBe(true);
			await desktop.close();
			desktop = undefined;
			desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory });
			const recovered = await recoveredWindow(desktop, 'unsaved empty workspace draft');
			await expect(recovered.page.locator('.ash-tab').filter({ hasText: 'Untitled-1' })).toHaveAttribute('data-state', 'dirty');
			expect(desktop.application.windows()).toHaveLength(2);
			const input = recovered.page.locator('[data-part="editor"] .stanza-editor-input');
			await input.focus();
			await input.press('ControlOrMeta+End');
			await input.press('End');
			await input.type(' edited after recovery');
			const edited = 'unsaved empty workspace draft edited after recovery';
			await expect.poll(() => records(directory).some(record => JSON.parse(record.content).content === edited)).toBe(true);
			await recovered.page.reload({ waitUntil: 'domcontentloaded' });
			await recoveredWindow(desktop, edited);
			expect(desktop.application.windows()).toHaveLength(2);
			expect(records(directory)).toHaveLength(1);
		} finally { try { await desktop?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10 }); } }
	});
}

test('Desktop migrates an IndexedDB draft only after shared storage acknowledges its content', async () => {
	test.setTimeout(90_000);
	const directory = await profile();
	let desktop: ElectronLaunchResult | undefined;
	try {
		desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory });
		const page = desktop.driver.workbench.page;
		await seedLegacy(page, 'untitled:/Untitled-1', 'legacy draft 内容');
		await page.reload({ waitUntil: 'domcontentloaded' });
		await recoveredWindow(desktop, 'legacy draft 内容');
		expect(records(directory).map(record => JSON.parse(record.content).content)).toEqual(['legacy draft 内容']);
		expect(await legacyCount(page)).toBe(0);
	} finally { try { await desktop?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10 }); } }
});

test('Desktop retains conflicting legacy content until an explicit save prevents its resurrection', { tag: ['@electron-app-server'] }, async ({ testWorkspace }) => {
	test.setTimeout(90_000);
	const directory = await profile();
	let desktop: ElectronLaunchResult | undefined;
	try {
		desktop = await launchElectron({ appServerMode: 'required', userDataDirectory: directory, workspaceDirectory: testWorkspace.directory, workspacePermissions: 'development' });
		const page = desktop.driver.workbench.page;
		await page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.ts' }).click();
		const input = page.locator('[data-part="editor"] .stanza-editor-input');
		await input.focus();
		await input.press('ControlOrMeta+A');
		await input.type('latest durable content');
		await expect.poll(() => records(directory).some(record => JSON.parse(record.content).content === 'latest durable content')).toBe(true);
		await seedLegacy(page, URI.file(testWorkspace.file).toString(), 'older legacy content');
		await page.reload({ waitUntil: 'domcontentloaded' });
		await recoveredWindow(desktop, 'latest durable content');
		expect(await legacyCount(page)).toBe(1);
		await page.locator('[data-part="editor"] .stanza-editor-input').press('ControlOrMeta+S');
		await expect.poll(() => records(directory)).toEqual([]);
		await expect.poll(() => legacyCount(page)).toBe(0);
		await page.reload({ waitUntil: 'domcontentloaded' });
		await new Workbench(page).waitForReady();
		expect(await readFile(testWorkspace.file, 'utf8')).toBe('latest durable content');
		expect(records(directory)).toEqual([]);
	} finally { try { await desktop?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10 }); } }
});

async function seedLegacy(page: Page, resource: string, content: string): Promise<void> {
	await page.evaluate(async ({ resource, content }) => {
		const bridge = (globalThis as unknown as { ash: ISandboxGlobals; }).ash;
		const workspace = await bridge.ipcRenderer.invoke('ash:workspace:context:read') as { id: string; };
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const opening = indexedDB.open('ash-working-copy-backups');
			opening.onsuccess = () => resolve(opening.result);
			opening.onerror = () => reject(opening.error);
		});
		try {
			await new Promise<void>((resolve, reject) => {
				const transaction = database.transaction('backups', 'readwrite');
				transaction.objectStore('backups').put({ key: `${workspace.id}\0${resource}`, workspaceId: workspace.id, resource, kind: 'text', content, updatedAt: 1, languageId: 'plaintext' });
				transaction.oncomplete = () => resolve();
				transaction.onerror = () => reject(transaction.error);
			});
		} finally { database.close(); }
	}, { resource, content });
}

async function legacyCount(page: Page): Promise<number> {
	return page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('ash-working-copy-backups'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
		try { return await new Promise<number>((resolve, reject) => { const request = database.transaction('backups', 'readonly').objectStore('backups').count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
		finally { database.close(); }
	});
}

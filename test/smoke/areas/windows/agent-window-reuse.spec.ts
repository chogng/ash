import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { parseWorkspace } from '../../../../src/ash/platform/workspace/common/workspace.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

test.use({ openWorkspace: false, electronWindowMode: 'hidden' });
const tag = ['@electron-ui', '@electron-app-server', '@darwin', '@win32'];

test('closing an Agent window with a dirty editor still honors Cancel and Discard', { tag }, async ({ application, workbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const page = await workbench.openAgentsWindow('electron', 'code');
	await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
	const editor = page.locator('[data-part="editor"]');
	const input = editor.locator('.stanza-editor-input');
	await input.focus();
	await input.pressSequentially('Keep this draft');
	const window = await application.browserWindow(page);
	try {
		const dialog = page.getByRole('dialog', { name: 'Save Changes', exact: true });
		await window.evaluate(w => w.close());
		await expect(dialog).toBeVisible();
		expect(await window.evaluate(w => w.isVisible())).toBe(false);
		await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => document.body.inert)).toBe(false);
		await expect(editor.locator('.stanza-editor-line-text').first()).toHaveText('Keep this draft');
		await window.evaluate(w => w.close());
		await expect(dialog).toBeVisible();
		await Promise.all([
			page.waitForEvent('close'),
			dialog.getByRole('button', { name: "Don't Save", exact: true }).click(),
		]);
		expect(workbench.page.isClosed()).toBe(false);
	} finally {
		await window.dispose();
	}
});

test.describe('Agent window reuse disabled', () => {
	test.use({ electronUserSettings: { 'window.reuseAgentWindow': false } });
	test('the native close releases the renderer before the next open', { tag }, async ({ application, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const page = await workbench.openAgentsWindow('electron');
		const reopened = await workbench.reopenAgentsWindow(application, page, 'titleBar');
		expect(page.isClosed()).toBe(true);
		expect(reopened).not.toBe(page);
	});
});

test('desktop writes and reopens a profile-local main process compile cache', { tag: '@electron-ui' }, async ({ application, reloadWorkbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const userData = await application.evaluate(({ app }) => app.getPath('userData'));
	const { application: next } = await reloadWorkbench('quit');
	if (!('windows' in next)) throw new Error('Expected Electron');
	const directory = await next.evaluate(() => process.getBuiltinModule('node:module')!.getCompileCacheDir());
	expect(directory).toBeDefined();
	expect(directory!.startsWith(join(userData, 'compile-cache'))).toBe(true);
	expect((await readdir(directory!, { withFileTypes: true })).some(entry => entry.isFile())).toBe(true);
});

test.describe('Native Agent window visibility', () => {
	test.skip(process.env.ASH_TEST_VISIBLE_WINDOWS !== '1', 'Native hide and show checks require explicit visible windows.');
	test.use({ electronWindowMode: 'inactive' });

	test('a visible Agent window resumes twice and stays closed in the saved IDE session', { tag }, async ({ application, workbench, reloadWorkbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const page = await workbench.openAgentsWindow('electron');
		const window = await application.browserWindow(page);
		try {
			const pid = await window.evaluate(w => w.webContents.getOSProcessId());
			const origin = await page.evaluate(() => performance.timeOrigin);
			for (let i = 0; i < 2; i++) {
				// The second close also checks that the first retention timer was retired.
				await window.evaluate(w => w.close());
				await expect.poll(() => window.evaluate(w => !w.isDestroyed() && !w.isVisible())).toBe(true);
				const resumed = await workbench.openAgentsWindow('electron');
				expect(resumed).toBe(page);
				await expect.poll(() => window.evaluate(w => w.isVisible() && !w.isMinimized())).toBe(true);
				expect(await window.evaluate(w => w.webContents.getOSProcessId())).toBe(pid);
				expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
				expect(await page.evaluate(() => document.body.inert)).toBe(false);
			}
			await window.evaluate(w => w.close());
			await expect.poll(() => window.evaluate(w => !w.isDestroyed() && !w.isVisible())).toBe(true);
		} finally {
			await window.dispose();
		}
		const userData = await application.evaluate(({ app }) => app.getPath('userData'));
		const restarted = await reloadWorkbench('quit');
		expect(page.isClosed()).toBe(true);
		const state = JSON.parse(await readFile(join(userData, 'User', 'globalStorage', 'storage.json'), 'utf8'));
		expect(state.windowSession.windows.map((entry: { kind: string; }) => entry.kind)).toEqual(['workbench']);
		expect(restarted.workbench.page.context().pages().some(p => p.url().endsWith('/sessions/electron-browser/sessions.html'))).toBe(false);
	});

	test('turning off reuse releases an already hidden Agent window', { tag }, async ({ application, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const page = await workbench.openAgentsWindow('electron');
		const window = await application.browserWindow(page);
		try {
			await window.evaluate(w => w.close());
			await expect.poll(() => window.evaluate(w => !w.isDestroyed() && !w.isVisible())).toBe(true);
			const profile = await application.evaluate(() => process.env.ASH_HOME!);
			await writeFile(join(profile, 'settings.json'), JSON.stringify({ 'window.reuseAgentWindow': false }));
			await expect.poll(() => page.isClosed(), { timeout: 15_000 }).toBe(true);
			expect(workbench.page.isClosed()).toBe(false);
		} finally {
			await window.dispose();
		}
	});

	test('a different project opens in a new renderer after a native close', { tag: ['@electron-ui', '@darwin', '@win32'] }, async ({ application, workbench, testWorkspace }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const page = await workbench.openAgentsWindow('electron');
		const window = await application.browserWindow(page);
		try {
			await window.evaluate(w => w.close());
			await expect.poll(() => window.evaluate(w => !w.isDestroyed() && !w.isVisible())).toBe(true);
			const opened = application.waitForEvent('window');
			await application.evaluate(({ app }, folder) => {
				app.emit('second-instance', {}, [process.execPath, app.getAppPath(), '--agents-window', '--folder', folder], process.cwd(), {});
			}, testWorkspace.directory);
			const next = await opened;
			await expect(next.locator('.ash-sessions-window[aria-busy="false"]')).toBeVisible();
			expect(page.isClosed()).toBe(true);
			const workspace = await next.evaluate(() => {
				const { ash } = globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string): Promise<unknown>; }; }; };
				return ash.ipcRenderer.invoke('ash:workspace:context:read');
			});
			expect(parseWorkspace(workspace).folders[0]?.uri.fsPath).toBe(URI.file(testWorkspace.directory).fsPath);
		} finally {
			await window.dispose();
		}
	});
});

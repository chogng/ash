// Run from the repository root against a prepared Desktop build, outside timing runs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const initial = 'alpha\nbeta';
const committed = '中文😀' + initial;
const root = mkdtempSync(join(tmpdir(), 'ash-editor-recovery-'));
let running;
const abort = new AbortController();
const interrupt = () => abort.abort();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupt);

async function waitFor(predicate, message) {
	for (let attempt = 0; attempt < 100; attempt++) {
		abort.signal.throwIfAborted();
		if (await predicate()) return;
		await delay(100);
	}
	throw new Error(message);
}

function hasBackup(directory) {
	const db = new DatabaseSync(join(directory, 'profile', 'state.sqlite3'), { readOnly: true });
	try {
		const rows = db.prepare("SELECT content FROM backup_contents WHERE client_id = 'ash-editor'").all();
		return rows.some(row => JSON.parse(row.content).content === committed);
	} finally {
		db.close();
	}
}

async function check(launchElectron, backend) {
	const userDataDirectory = join(root, backend);
	const workspaceDirectory = join(root, backend + '-workspace');
	mkdirSync(join(userDataDirectory, 'profile'), { recursive: true });
	mkdirSync(workspaceDirectory);
	writeFileSync(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({
		'editor.textBufferBackend': backend,
		'editor.experimentalGpuAcceleration': 'on',
	}));
	const file = join(workspaceDirectory, 'ime.txt');
	writeFileSync(file, initial);
	running = await launchElectron({
		appServerMode: 'required', windowMode: 'active', desktopDirectory: process.cwd(),
		userDataDirectory, workspaceDirectory, workspacePermissions: 'development',
	});
	const { application, driver } = running;
	const page = driver.currentPage;
	await driver.workbench.openExplorer();
	const chunk = readdirSync('.build/desktop/renderer/ash/assets').find(name => /^textModel-.*\.js$/.test(name));
	assert.ok(chunk, 'Expected the Desktop textModel chunk');
	await page.evaluate(async name => {
		const { TextModel } = await import(new URL('../../assets/' + name, location.href));
		const register = TextModel.prototype.registerViewModel;
		TextModel.prototype.registerViewModel = function (view) {
			if (this.getText() === 'alpha\nbeta') window.fixtureModel = this;
			return register.call(this, view);
		};
	}, chunk);
	await page.locator('.ash-explorer').getByRole('treeitem', { name: 'ime.txt', exact: true }).dblclick();
	await driver.workbench.editors.groupAt(0).editor.waitForEditorFocus();
	await page.waitForFunction(() => !!window.fixtureModel);
	assert.equal(await page.evaluate(() => !!window.fixtureModel.getTextBuffer().rust), backend === 'rust');
	await page.evaluate(() => {
		const context = document.activeElement.editContext;
		window.phases = [];
		for (const event of ['compositionstart', 'compositionend']) {
			context.addEventListener(event, () => window.phases.push(event));
		}
	});
	const session = await page.context().newCDPSession(page);
	const verify = text => page.waitForFunction(expected => window.fixtureModel.getText() === expected, text, { timeout: 5000 });
	for (const text of ['ni', '', 'zh', '中文']) {
		await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
		await verify(text + initial);
	}
	await session.send('Input.insertText', { text: '中文😀' });
	await verify(committed);
	assert.deepEqual(await page.evaluate(() => window.phases), [
		'compositionstart', 'compositionend', 'compositionstart', 'compositionend',
	]);
	await page.keyboard.press('ControlOrMeta+z');
	await verify(initial);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await verify(committed);
	const directory = await application.evaluate(({ app }) => app.getPath('userData'));
	await waitFor(() => hasBackup(directory), 'Missing durable backup');
	assert.equal(readFileSync(file, 'utf8'), initial);

	// Only automate the crash dialog in this disposable Electron instance.
	await application.evaluate(({ dialog }) => {
		const original = dialog.showMessageBox;
		dialog.showMessageBox = async (...args) => {
			const options = args.at(-1);
			const response = options.buttons?.findIndex(label => /^(Reopen|重新打开)$/.test(label));
			if (response >= 0) return { response, checkboxChecked: false };
			return original.apply(dialog, args);
		};
	});
	const windowHandle = await application.browserWindow(page);
	const reopened = application.waitForEvent('window', { timeout: 15000 });
	await windowHandle.evaluate(win => win.webContents.forcefullyCrashRenderer());
	const recovered = await reopened;
	await recovered.bringToFront();
	await recovered.locator('.ash-tab[data-state="dirty"]').filter({ hasText: 'ime.txt' }).click({ timeout: 10000 });
	// Restoring the dirty tab can precede attaching the editor input.
	// Target the new control explicitly so the shortcut cannot go to the tab.
	const input = recovered.locator('.stanza-editor-input').filter({ visible: true }).first();
	await input.waitFor({ state: 'attached', timeout: 10000 });
	await input.focus();
	await recovered.waitForFunction(() => document.activeElement?.classList.contains('stanza-editor-input'));
	await input.press('ControlOrMeta+s');
	await waitFor(() => readFileSync(file, 'utf8') !== initial, 'Save did not update the fixture on disk');
	assert.equal(readFileSync(file, 'utf8'), committed);
	await waitFor(() => !hasBackup(directory), 'Backup remained after save');
	console.log(backend, 'passed composition, undo/redo, renderer crash, reopen and save');
}

try {
	const outfile = join(root, 'launch.mjs');
	symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'junction');
	await build({ entryPoints: ['test/automation/playwrightElectron.ts'], platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile });
	const { launchElectron } = await import(pathToFileURL(outfile).href);
	for (const backend of ['typescript', 'rust']) {
		abort.signal.throwIfAborted();
		try {
			await check(launchElectron, backend);
		} finally {
			await running?.close();
			running = undefined;
		}
	}
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

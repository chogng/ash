// Run directly for installed VS Code, or load through Ash's Desktop scenario runner.
const { chromium, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

const files = [
	...[100, 1000, 10000, 100000].map(size => ({ size, name: size + '.txt', line: i => i % 25 ? '  body' + i : 'head' + i })),
	{ size: 1000, name: 'regions.js', line: i => i % 25 === 0 ? '// #region head' + i : i % 25 === 24 ? '// #endregion' : 'let body' + i + ';' },
	{ size: 1000, name: 'functions.ts', line: i => i % 25 === 0 ? 'function head' + i + '() {' : i % 25 === 24 ? '}' : 'let body' + i + ';' },
];
const settings = {
	'[typescript]': { 'editor.foldingStrategy': 'auto' },
	'editor.folding': true, 'editor.foldingStrategy': 'indentation', 'editor.foldingMaximumRegions': 5000,
	'editor.minimap.enabled': false, 'editor.wordWrap': 'off', 'editor.smoothScrolling': false,
	'editor.lineHeight': 20, 'editor.showFoldingControls': 'always', 'workbench.startupEditor': 'none',
	'workbench.secondarySideBar.defaultVisibility': 'hidden', 'workbench.editor.enablePreview': false, 'files.autoSave': 'off',
};
function fixture(root) {
	const folder = join(root, 'folding');
	mkdirSync(folder);
	for (const { size, name, line } of files) {
		const lines = Array.from({ length: size }, (_, i) => line(i));
		writeFileSync(join(folder, name), lines.join('\n'));
	}
	return folder;
}

async function measure(page, editor, product, { name, size }) {
	const row = editor.locator('.view-lines > .view-line').nth(1);
	await expect(row).toContainText('body1');
	await editor.locator('[class*="folding-expanded"]').first().waitFor({ state: 'attached' });
	// Start at the second key of the real chord. Read the changed text in
	// the first rendered block, then wait for the following frame callback.
	const samples = { fold: [], unfold: [] };
	let foldedRow;
	const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
	for (let i = 0; i < 20; i++) {
		for (const key of ['fold', 'unfold']) {
			const fold = key === 'fold';
			await page.keyboard.press(mod + '+k');
			await editor.evaluate((root, fold) => {
				window.foldSample = new Promise((resolve, reject) => {
					const timer = setTimeout(() => {
						stop();
						reject(Error('No matching fold transition: ' + root.querySelector('.view-lines')?.textContent.slice(0, 120)));
					}, 4000);
					let start;
					const observer = new MutationObserver(() => {
						const second = root.querySelectorAll('.view-lines > .view-line')[1];
						if (!second || !(fold ? /head25|^\s*}\s*$/.test(second.textContent) : second.textContent.includes('body1'))) return;
						const dom = performance.now() - start;
						stop();
						requestAnimationFrame(() => resolve({ dom, frame: performance.now() - start }));
					});
					function stop() {
						clearTimeout(timer);
						observer.disconnect();
						window.removeEventListener('keydown', begin, true);
					}
					function begin(event) {
						if (event.code !== (fold ? 'Digit0' : 'KeyJ')) return;
						start = event.timeStamp;
						observer.observe(root, { subtree: true, childList: true, characterData: true });
					}
					window.addEventListener('keydown', begin, true);
				});
			}, fold);
			await page.keyboard.press(mod + (fold ? '+0' : '+j'));
			const sample = await page.evaluate(() => window.foldSample);
			await expect(row).toContainText(fold ? /head25|^\s*}\s*$/ : 'body1');
			if (fold && i === 2) foldedRow = await row.textContent();
			if (i >= 3) samples[key].push(sample);
		}
	}
	const medians = {};
	for (const [key, times] of Object.entries(samples)) {
		for (const field of ['dom', 'frame']) medians[key + '_' + field] = Number(times.map(t => t[field]).sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(2));
	}
	const viewport = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
	const result = { product, name, size, medians, viewport, editor: await editor.boundingBox(), foldedRow, samples };
	console.log('FOLD_RESULT', JSON.stringify(result));
	return JSON.stringify(medians);
}

async function vscode() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'ash-fold-vscode-')));
	let proc;
	let browser;
	const abort = () => { proc?.kill('SIGTERM'); };
	process.once('SIGINT', abort);
	process.once('SIGTERM', abort);
	try {
		const workspace = fixture(root);
		const profile = join(root, 'profile');
		mkdirSync(join(profile, 'User'), { recursive: true });
		writeFileSync(join(profile, 'User/settings.json'), JSON.stringify({ ...settings, 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'workbench.tips.enabled': false }));
		const executable = process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
		proc = spawn(executable, ['--user-data-dir=' + profile, '--extensions-dir=' + join(root, 'extensions'),
			'--remote-debugging-port=0', '--disable-extensions', '--disable-workspace-trust', '--skip-welcome',
			'--skip-release-notes', '--new-window', workspace], { stdio: 'ignore' });
		const port = join(profile, 'DevToolsActivePort');
		let endpoint;
		for (let i = 0; i < 200 && proc.exitCode === null; i++) {
			try {
				const [number, path] = readFileSync(port, 'utf8').trim().split('\n');
				if (path) { endpoint = 'ws://127.0.0.1:' + number + path; break; }
			} catch {}
			await delay(100);
		}
		if (!endpoint) throw Error('No isolated VS Code CDP endpoint');
		browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
		const context = browser.contexts()[0];
		let page;
		for (let i = 0; i < 200; i++) {
			page = context.pages().find(p => p.url().includes('workbench.html'));
			if (page) break;
			await delay(100);
		}
		if (!page) throw Error('No VS Code workbench');
		await page.locator('.monaco-workbench').waitFor();
		await page.bringToFront();
		await page.keyboard.press('Escape');
		for (const file of files) {
			const { name } = file;
			await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
			const box = page.locator('.quick-input-widget input:visible').first();
			await box.fill(name);
			await page.locator('.quick-input-widget .monaco-list-row').first().getByText(name, { exact: true }).waitFor();
			await box.press('Enter');
			const editor = page.locator('.part.editor .monaco-editor:visible').filter({ hasText: 'head0' }).first();
			await editor.waitFor();
			await page.locator('.part.editor .tab.active').getByText(name, { exact: true }).first().waitFor();
			await delay(600);
			await measure(page, editor, 'VS Code', file);
		}
	} finally {
		await browser?.close().catch(() => {});
		if (proc && proc.exitCode === null && !proc.signalCode) {
			proc.kill('SIGTERM');
			await Promise.race([once(proc, 'exit'), delay(4000)]);
			if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL');
		}
		rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (require.main === module) {
	vscode().catch(error => { console.error(error); process.exitCode = 1; });
} else {
	module.exports = {
		id: 'desktop-folding', title: 'Desktop folding latency', scenarioPath: __filename,
		workspacePath: fixture(mkdtempSync(join(tmpdir(), 'ash-folding-'))), userSettings: settings, stepPauseMs: 0,
		steps: files.map(file => ({
			id: 'FOLD-' + file.name.split('.')[0], title: 'Fold and unfold ' + file.name,
			async run({ page, workbench }) {
				const { name } = file;
				await workbench.quickaccess.open(name);
				await workbench.quickaccess.select(name);
				const group = workbench.editors.groupAt(0);
				await expect(group.tabs.filter({ hasText: name })).toHaveAttribute('aria-selected', 'true');
				await group.editor.waitForEditorFocus();
				await workbench.waitForUiIdle();
				await delay(600);
				return measure(page, group.editor.element, 'Ash', file);
			},
		})),
	};
}

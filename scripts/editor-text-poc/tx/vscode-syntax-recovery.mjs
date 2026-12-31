// Desktop comparison for syntax-recovery.mjs. Only the isolated test window is instrumented.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

import { burst, editedLine, fixtures, keys, position, rounds, scenario, sizes, visibleLines } from './syntax-workload.mjs';

const requested = process.argv.slice(5).filter(arg => arg.startsWith('--textmate='));
assert.ok(requested.length <= 1 && requested.every(arg => ['--textmate=js', '--textmate=wasm'].includes(arg)));
const engine = requested[0]?.slice('--textmate='.length);
const windows = process.platform === 'win32';
const install = process.env.VSCODE_INSTALL_DIR ?? (windows
	? join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code')
	: '/Applications/Visual Studio Code.app/Contents');
const executable = join(install, windows ? 'Code.exe' : 'MacOS/Code');
// Recent Windows packages keep the workbench under a commit-specific directory.
const candidates = windows ? [install, ...readdirSync(install).filter(name => /^[a-f0-9]{10}$/i.test(name)).map(name => join(install, name))] : [install];
const roots = candidates.filter(dir => existsSync(join(dir, 'Resources/app/product.json')));
assert.equal(roots.length, 1, 'Expected one VS Code workbench in ' + install);
const app = roots[0];
const build = JSON.parse(readFileSync(join(app, 'Resources/app/product.json'), 'utf8')).commit;
const root = mkdtempSync(join(tmpdir(), 'vscode-syntax-'));
const profile = join(root, 'profile'), workspace = join(root, 'workspace');
let host, browser;
const abort = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { abort.abort(); host?.kill(); });
async function until(read) {
	for (let i = 0; i < 300; i++) {
		abort.signal.throwIfAborted();
		const value = read();
		if (value) return value;
		await delay(100);
	}
	throw new Error('VS Code failed to start');
}

try {
	mkdirSync(join(profile, 'User'), { recursive: true });
	mkdirSync(workspace);
	writeFileSync(join(profile, 'User/settings.json'), JSON.stringify({
		'editor.textMateWebAssembly': engine === undefined ? undefined : engine === 'wasm',
		'editor.fontFamily': 'Menlo', 'editor.fontSize': 14, 'editor.lineHeight': 20, 'editor.wordWrap': 'off',
		'editor.experimentalGpuAcceleration': 'on', 'workbench.startupEditor': 'none', 'update.mode': 'none',
		'telemetry.telemetryLevel': 'off', 'files.autoSave': 'off', 'workbench.secondarySideBar.defaultVisibility': 'hidden',
	}));
	fixtures(workspace);
	host = spawn(executable, ['--user-data-dir=' + profile, '--extensions-dir=' + join(root, 'extensions'),
		'--disable-extensions', '--disable-updates', '--skip-welcome', '--skip-release-notes', '--new-window',
		'--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', workspace], { stdio: 'ignore', windowsHide: true });
	const portFile = join(profile, 'DevToolsActivePort');
	const port = await until(() => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0]);
	browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
	const page = await until(() => browser.contexts()[0].pages().find(p => p.url().includes('workbench')));
	await page.bringToFront();
	await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+e' : 'Control+Shift+e');
	await page.locator('.explorer-viewlet .monaco-list-row').first().waitFor();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 903, deviceScaleFactor: 0, mobile: false });
	// Capture the model once, then disable debugger instrumentation before input.
	const source = readFileSync(join(app, 'Resources/app/out/vs/workbench/workbench.desktop.main.js'), 'utf8');
	const marker = 'onBeforeAttached(){return this._attachedEditorCount++';
	assert.ok(source.includes(marker), 'Check TextModel.onBeforeAttached in this VS Code build');
	const prefix = source.slice(0, source.indexOf(marker) + 'onBeforeAttached(){'.length).split('\n');
	for (const n of sizes) {
		const name = 'test' + n + '.js';
		await cdp.send('Debugger.enable');
		const { breakpointId } = await cdp.send('Debugger.setBreakpointByUrl', {
			urlRegex: 'workbench[.]desktop[.]main[.]js$', lineNumber: prefix.length - 1, columnNumber: prefix.at(-1).length,
			condition: 'this.uri?.path.endsWith("/' + name + '") && (globalThis.syntaxModel=this,false)',
		});
		await page.locator('.explorer-viewlet .monaco-list-row').filter({ hasText: name }).first().dblclick();
		await page.waitForFunction(n => window.syntaxModel?.getLineCount() === n, n, { timeout: 120000 });
		await cdp.send('Debugger.removeBreakpoint', { breakpointId });
		await cdp.send('Debugger.disable');
		await position(page, n);
		await page.evaluate(visibleLines => {
			window.stopWatch?.();
			const m = window.syntaxModel;
			const accurate = () => Array.from({ length: visibleLines }, (_, i) => i + 1).every(i => m.tokenization.hasAccurateTokensForLine(i));
			const input = e => {
				if (e.key === 'x' || e.key === 'Backspace') {
					window.sample = { start: e.timeStamp, version: m.getVersionId() + 1 };
				}
			};
			const check = () => {
				const sample = window.sample;
				if (!sample || sample.version !== m.getVersionId() || sample.ready !== undefined) return;
				if (m.tokenization.hasAccurateTokensForLine(1)) sample.firstLine ??= performance.now() - sample.start;
				if (accurate()) sample.ready = performance.now() - sample.start;
			};
			window.accurate = accurate;
			window.sample = undefined;
			addEventListener('keydown', input, true);
			const watchers = [m.onDidChangeTokens(() => queueMicrotask(check)), m.onDidChangeContent(() => queueMicrotask(check))];
			window.stopWatch = () => { removeEventListener('keydown', input, true); watchers.forEach(w => w.dispose()); };
		}, visibleLines);
		await page.waitForFunction(() => window.accurate() && syntaxModel.tokenization.getLineTokens(1).getCount() > 1);
		// Check the active foreground grammar outside the timed loop. A setting
		// alone cannot distinguish a loaded implementation from a fallback.
		const textMate = await page.evaluate(() => {
			const support = syntaxModel.tokenization.tokens.get()._tokenizer?.tokenizationSupport;
			const grammar = (support?._actual ?? support)?._grammar;
			if (typeof grammar?.tokenizeLine2 !== 'function') return 'unknown';
			if (typeof grammar._handle === 'function' && grammar._h != null) return 'wasm';
			if (grammar._onigLib && typeof grammar.createOnigScanner === 'function') return 'js';
			return 'unknown';
		});
		if (engine) assert.equal(textMate, engine, 'Unexpected active VS Code TextMate implementation');
		let version = await page.evaluate(() => syntaxModel.getVersionId());
		const samples = [];
		for (let round = 0; round < rounds; round++) {
			version = await burst(page, abort.signal, n, round, version,
				([v, line, row]) => syntaxModel.getVersionId() === v && syntaxModel.getLineContent(row) === line);
			await page.waitForFunction(v => window.sample?.version === v && sample.ready !== undefined && window.accurate(), version);
			const row = await page.evaluate(line => ({ firstLineMs: sample.firstLine, recoveryMs: sample.ready, tokens: syntaxModel.tokenization.getLineTokens(line).getCount() }), editedLine);
			assert.ok(row.tokens > 1 && row.firstLineMs <= row.recoveryMs);
			console.log(JSON.stringify({ build, textMate, scenario, n, round, version, ...row }));
			samples.push(row.recoveryMs);
		}
		samples.sort((a, b) => a - b);
		console.log(JSON.stringify({ build, textMate, scenario, n, rounds, keys, p95: samples[Math.ceil(rounds * 0.95) - 1] }));
	}
} finally {
	await browser?.close().catch(() => undefined);
	if (host?.exitCode === null && !host.signalCode) {
		const exited = new Promise(resolve => host.once('exit', resolve));
		host.kill();
		await Promise.race([exited, delay(4000)]);
		if (host.exitCode === null && !host.signalCode) { host.kill('SIGKILL'); await exited; }
	}
	rmSync(root, { recursive: true, force: true, maxRetries: 12 });
}

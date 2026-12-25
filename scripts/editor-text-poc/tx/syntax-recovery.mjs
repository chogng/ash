// Arguments: burst count, keys per burst, scenario, optional --facts.
// Keep the on-demand structure measurement separate from the typing baseline.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { burst, fixtures, keys, position, rounds, scenario, sizes, visibleLines } from './syntax-workload.mjs';

const withFacts = process.argv[5] === '--facts';
const chunk = readdirSync('.build/desktop/renderer/ash/assets').find(name => /^textModel-.*\.js$/.test(name));
assert.ok(chunk, 'Build the Desktop renderer first');

const root = mkdtempSync(join(tmpdir(), 'ash-syntax-recovery-'));
let running;
const abort = new AbortController();
const interrupt = () => abort.abort();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupt);

async function check(launchElectron, backend) {
	const userDataDirectory = join(root, backend);
	const workspaceDirectory = join(root, backend + '-workspace');
	mkdirSync(join(userDataDirectory, 'profile'), { recursive: true });
	mkdirSync(workspaceDirectory);
	writeFileSync(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({
		'editor.textBufferBackend': backend, 'editor.experimental.treeSitterTelemetry': true,
		'editor.experimentalGpuAcceleration': 'on', 'editor.wordWrap': 'off',
		'editor.fontFamily': 'Menlo', 'editor.fontSize': 14, 'editor.lineHeight': 20,
	}));
	fixtures(workspaceDirectory);
	running = await launchElectron({
		appServerMode: 'required', windowMode: 'active', desktopDirectory: process.cwd(),
		userDataDirectory, workspaceDirectory, workspacePermissions: 'development',
	});
	const { driver, application } = running;
	await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1440, height: 903 }));
	const page = driver.currentPage;
	page.on('pageerror', error => console.error(error.message));
	page.on('console', message => {
		if (message.type() === 'error' || message.type() === 'warning') console.error(message.text().slice(0, 250));
	});
	await driver.workbench.openExplorer();
	await page.evaluate(async ({ chunk, visibleLines }) => {
		const prototype = (await import(new URL('../../assets/' + chunk, location.href))).TextModel.prototype;
		const register = prototype.registerViewModel;
		prototype.registerViewModel = function (...args) {
			if (this.uri.path.endsWith('/' + window.fixture) && window.model !== this) {
				window.model = this;
				this.onDidChangeTokens(() => {
					if (this === window.model && this.version === window.target && this.tokenization.hasAccurateTokensForLine(1)) {
						window.firstLine ??= performance.now() - window.start;
						if (window.commonReady === undefined) {
							let ready = true;
							for (let i = 1; i <= visibleLines; i++) ready &&= this.tokenization.hasAccurateTokensForLine(i);
							if (ready) window.commonReady = performance.now() - window.start;
						}
						// BackgroundTokenizationState.Completed covers the model's visible ranges.
						if (this.tokenization.backgroundTokenizationState === 2 && window.recovery === undefined) {
							window.recovery = performance.now() - window.start;
							if (this.version === window.factsTarget) {
								const version = this.version;
								const tree = this.tokenization.syntaxTree;
								const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
								window.structure = tree.getFacts(token).then(facts => {
									if (this.version !== version || tree.modelVersion !== version) throw new Error('Obsolete facts');
									return { structureMs: performance.now() - window.start, symbols: facts.symbols.length, folds: facts.folds.length, diagnostics: facts.diagnostics.length };
								});
								void window.structure.catch(() => undefined);
							}
						}
					}
				});
			}
			return register.apply(this, args);
		};
		addEventListener('keydown', event => {
			if (event.key === 'x' || event.key === 'Backspace') {
				window.target = window.model.version + 1;
				window.start = event.timeStamp;
				window.commonReady = window.firstLine = window.recovery = undefined;
			}
		}, true);
	}, { chunk, visibleLines });
	for (const n of sizes) {
		const name = 'test' + n + '.js';
		await page.evaluate(name => { window.fixture = name; window.model = undefined; }, name);
		await page.locator('.ash-explorer').getByRole('treeitem', { name, exact: true }).dblclick();
		await driver.workbench.editors.groupAt(0).editor.waitForEditorFocus();
		try {
			await page.waitForFunction(n => window.model?.getLineCount() === n && model.tokenization.hasAccurateTokensForLine(1), n, { timeout: 120000 });
		} catch (error) {
			console.error(await page.evaluate(() => ({
				fixture: window.fixture, lines: window.model?.getLineCount(), version: window.model?.version,
				recent: performance.getEntriesByName('ash.treeSitter.query').slice(-2).map(event => event.detail),
			})));
			throw error;
		}
		await position(page, n);
		let version = await page.evaluate(() => model.version);
		const samples = [];
		for (let round = 0; round < rounds; round++) {
			const previous = version;
			if (withFacts) {
				await page.evaluate(target => {
					window.factsTarget = target;
					window.structure = undefined;
				}, previous + keys + (round ? 0 : 2));
			}
			version = await burst(page, abort.signal, n, round, version,
				([v, line, row]) => model.version === v && model.getLineContent(row) === line);
			await page.waitForFunction(v => window.target === v && window.recovery !== undefined && model.tokenization.hasAccurateTokensForLine(1), version);
			const row = await page.evaluate(previous => {
				const events = performance.getEntriesByName('ash.treeSitter.query').map(e => e.detail)
					.filter(e => e.model === model.uri.path && e.version > previous);
				const query = events.find(e => e.version === model.version && e.completed);
				const parse = performance.getEntriesByName('ash.treeSitter.parse').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version);
				const firstLineMs = window.firstLine;
				const parseMs = parse?.duration ?? 0;
				return { commonMs: window.commonReady, firstLineMs, parseMs, version: model.version, rust: !!model.getTextBuffer().rust, recoveryMs: window.recovery,
					cancelledOrStale: events.filter(e => !e.completed).length, query };
			}, previous);
			if (withFacts) {
				const observed = await page.evaluate(async () => {
					const output = await window.structure;
					const facts = performance.getEntriesByName('ash.treeSitter.facts').map(e => e.detail)
						.find(e => e.model === model.uri.path && e.version === model.version && e.completed);
					return { ...output, facts };
				});
				assert.equal(observed.facts?.execution, 'rust');
				assert.equal(observed.facts.version, version);
				assert.ok(Number.isFinite(observed.structureMs) && observed.structureMs >= row.recoveryMs);
				assert.equal(observed.diagnostics, 0);
				Object.assign(row, observed);
			}
			assert.equal(row.rust, backend === 'rust');
			assert.equal(row.query?.execution, 'rust');
			assert.equal(row.version, version);
			assert.ok(Number.isFinite(row.commonMs) && Number.isFinite(row.recoveryMs) && row.firstLineMs <= row.recoveryMs);
			console.log(JSON.stringify({ backend, scenario, n, round, ...row }));
			samples.push(row.recoveryMs);
		}
		samples.sort((a, b) => a - b);
		console.log(JSON.stringify({ backend, scenario, n, rounds, keys, p95: samples[Math.ceil(rounds * 0.95) - 1] }));
	}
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

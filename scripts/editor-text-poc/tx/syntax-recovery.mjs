// Arguments: burst count, keys per burst, scenario, optional --facts, --cpu, --audit.
// Keep the on-demand structure measurement separate from the typing baseline.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { burst, fixtures, keys, position, rounds, scenario, sizes, visibleLines } from './syntax-workload.mjs';

const withFacts = process.argv.includes('--facts');
const traceCpu = process.argv.includes('--cpu');
const audit = process.argv.includes('--audit');
const chunk = readdirSync('.build/desktop/renderer/ash/assets').find(name => /^textModel-.*\.js$/.test(name));
assert.ok(chunk, 'Build the Desktop renderer first');

const root = mkdtempSync(join(tmpdir(), 'ash-syntax-recovery-'));
let running;
const abort = new AbortController();
const interrupt = () => abort.abort();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupt);

// Only compare ticks from the same renderer thread. Wall time less thread CPU
// includes idle time, blocking and descheduling, not just scheduler latency.
async function traceBurst(page, run) {
	if (!traceCpu) return { version: await run() };
	const cdp = await page.context().newCDPSession(page);
	const events = new Map();
	const collect = ({ value }) => {
		for (const event of value) if (event.name.startsWith('ash.syntaxProbe.')) events.set(event.name, event);
	};
	cdp.on('Tracing.dataCollected', collect);
	try {
		await cdp.send('Tracing.start', { categories: 'blink.user_timing', transferMode: 'ReportEvents' });
		let version;
		try { version = await run(); }
		finally {
			const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
			await cdp.send('Tracing.end');
			await done;
		}
		const start = events.get('ash.syntaxProbe.start.' + version);
		const end = events.get('ash.syntaxProbe.ready.' + version);
		assert.ok(start && end && start.pid === end.pid && start.tid === end.tid);
		assert.ok(Number.isFinite(start.tts) && end.tts >= start.tts, 'Trace did not supply renderer thread ticks');
		return { version, renderer: { observedToReadyMs: (end.ts - start.ts) / 1000, threadCpuMs: (end.tts - start.tts) / 1000 } };
	} finally {
		cdp.off('Tracing.dataCollected', collect);
		await cdp.detach();
	}
}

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
	await page.evaluate(async ({ chunk, visibleLines, traceCpu }) => {
		const prototype = (await import(new URL('../../assets/' + chunk, location.href))).TextModel.prototype;
		const register = prototype.registerViewModel;
		prototype.registerViewModel = function (...args) {
			if (this.uri.path.endsWith('/' + window.fixture) && window.model !== this) {
				window.model = this;
				this.onDidChangeContent(change => {
					if (this === window.model && change.version === window.target) window.contentEventAt = performance.now();
				});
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
							if (traceCpu) performance.mark('ash.syntaxProbe.ready.' + this.version);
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
				window.observedAt = performance.now();
				if (traceCpu) performance.mark('ash.syntaxProbe.start.' + window.target);
				window.contentEventAt = undefined;
				window.commonReady = window.firstLine = window.recovery = undefined;
			}
		}, true);
	}, { chunk, visibleLines, traceCpu });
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
			const measured = await traceBurst(page, async () => {
				const next = await burst(page, abort.signal, n, round, previous,
					([v, line, row]) => model.version === v && model.getLineContent(row) === line);
				if (traceCpu) await page.waitForFunction(v => window.target === v && window.recovery !== undefined, next);
				return next;
			});
			version = measured.version;
			await page.waitForFunction(v => window.target === v && window.recovery !== undefined && model.tokenization.hasAccurateTokensForLine(1), version);
			const row = await page.evaluate(({ previous, scenario }) => {
				const tree = model.tokenization.syntaxTree;
				if (tree.modelVersion !== model.version) throw new Error('Obsolete viewport');
				if (scenario === 'function') {
					const line = model.getLineContent(2);
					const properties = tree.getTokenCaptures(2).filter(token => token.name === 'property');
					if (properties.length !== 1 || line.slice(properties[0].start, properties[0].end) !== line.split('.')[1].split(' ')[0]) {
						throw new Error('The edited member capture does not match the new text');
					}
				}
				const events = performance.getEntriesByName('ash.treeSitter.query').map(e => e.detail)
					.filter(e => e.model === model.uri.path && e.version > previous);
				const factsAttempts = performance.getEntriesByName('ash.treeSitter.facts').map(e => e.detail)
					.filter(e => e.model === model.uri.path && e.version > previous)
					.map(({ version, completed, cancellation }) => ({ version, completed, cancellation }));
				const query = events.find(e => e.version === model.version && e.completed);
				const reuse = performance.getEntriesByName('ash.treeSitter.reuse').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version && e.completed);
				const parse = performance.getEntriesByName('ash.treeSitter.parse').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version);
				const firstLineMs = window.firstLine;
				const parseMs = reuse ? undefined : parse?.duration ?? 0;
				return { inputAt: window.start, observedAt: window.observedAt, contentEventAt: window.contentEventAt,
					visibleAt: window.start + window.recovery, reuse, factsAttempts,
					commonMs: window.commonReady, firstLineMs, parseMs, version: model.version, rust: !!model.getTextBuffer().rust, recoveryMs: window.recovery,
					cancelledOrStale: events.filter(e => !e.completed).length, query };
			}, { previous, scenario });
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
				if (scenario === 'function') {
					assert.equal(observed.symbols, 1);
					assert.equal(observed.folds, 1);
				}
				Object.assign(row, observed);
			}
			assert.equal(row.rust, backend === 'rust');
			assert.equal((row.reuse ?? row.query)?.execution, 'rust');
			assert.ok(row.inputAt <= row.observedAt && row.inputAt <= row.contentEventAt);
			const { requestedAt, dispatchedAt, receivedAt, appliedAt, server } = row.reuse ?? row.query;
			if (server) {
				assert.ok(row.inputAt <= requestedAt && requestedAt <= dispatchedAt && dispatchedAt <= receivedAt && receivedAt <= appliedAt);
				assert.ok(0 <= server.admittedMs && server.admittedMs <= server.executingMs && server.executingMs <= server.handlerMs
					&& server.handlerMs <= server.preparedMs && server.preparedMs <= server.finishedMs);
				assert.ok(server.threadCpuMs === null || server.threadCpuMs >= 0);
			}
			if (appliedAt !== undefined) assert.ok(appliedAt <= row.visibleAt + 0.001);
			assert.equal(row.version, version);
			assert.ok(Number.isFinite(row.commonMs) && Number.isFinite(row.recoveryMs) && row.firstLineMs <= row.recoveryMs);
			console.log(JSON.stringify({ backend, scenario, n, round, renderer: measured.renderer, ...row }));
			samples.push(row.recoveryMs);
		}
		samples.sort((a, b) => a - b);
		// Include late cancellations, after all timed samples. A pair of consumers
		// must join the last version, even if that version is still in flight.
		const structureAudit = audit ? await page.evaluate(async version => {
			const tree = model.tokenization.syntaxTree;
			const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
			const [a, b] = await Promise.all([tree.getFacts(token), tree.getFacts(token)]);
			if (a !== b || model.version !== version || tree.modelVersion !== version) throw new Error('Unshared or stale facts');
			const attempts = performance.getEntriesByName('ash.treeSitter.facts').map(e => e.detail)
				.filter(e => e.model === model.uri.path);
			const successes = attempts.filter(e => e.completed);
			const completed = successes.map(e => e.version);
			const requests = successes.map(e => [e.sessionId, e.tabSize, e.version].join('/'));
			if (new Set(requests).size !== requests.length || completed.at(-1) !== version) {
				throw new Error('Duplicate or missing facts for ' + version + ': ' + JSON.stringify(requests));
			}
			return {
				completed, sessions: [...new Set(attempts.map(e => e.sessionId))],
				superseded: attempts.filter(e => e.cancellation === 'superseded').length,
				preempted: attempts.filter(e => e.cancellation === 'viewport').length,
			};
		}, version) : undefined;
		console.log(JSON.stringify({ backend, scenario, n, rounds, keys, structureAudit, p95: samples[Math.ceil(rounds * 0.95) - 1] }));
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

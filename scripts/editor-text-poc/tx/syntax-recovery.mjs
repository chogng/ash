// Arguments: burst count, keys per burst, scenario, optional --facts, --cpu, --timeline, --audit, --overlap, --paint, --microtask, --require-local, --native-only, --oracle, --large-only, --rust-first.
// Keep the on-demand structure measurement separate from the typing baseline.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { burst, fixtures, keys, editedLine, expressionOperator, memberEdit, position, rounds, scenario, sizes as fixtureSizes, visibleLines } from './syntax-workload.mjs';

// Keep the same workspace and key sequence, but let the large file own the first edit.
const sizes = process.argv.includes('--large-only') ? fixtureSizes.slice(-1) : fixtureSizes;
const requireLocal = process.argv.includes('--require-local');
const nativeOnly = process.argv.includes('--native-only');
assert.ok(!nativeOnly || (expressionOperator && !requireLocal), '--native-only requires an expression fixture without --require-local');
const oracle = process.argv.includes('--oracle');
const withFacts = process.argv.includes('--facts');
const timeline = process.argv.includes('--timeline');
const traceCpu = timeline || process.argv.includes('--cpu');
const audit = process.argv.includes('--audit');
const probeOverlap = process.argv.includes('--overlap');
const tracePaint = process.argv.includes('--paint');
const compareMicrotask = process.argv.includes('--microtask');
// Optimized builds can fold TextModel into a shared chunk and shorten its export name.
const assets = '.build/desktop/renderer/ash/assets';
const chunk = readdirSync(assets).find(name => name.endsWith('.js') &&
	readFileSync(join(assets, name), 'utf8').includes('View model is already registered'));
assert.ok(chunk, 'Build the Desktop renderer first');

const root = mkdtempSync(join(tmpdir(), 'ash-syntax-recovery-'));
let running;
const abort = new AbortController();
const interrupt = () => abort.abort();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupt);

// Only compare ticks from the same renderer thread. Wall time less thread CPU
// includes idle time, blocking and descheduling, not just scheduler latency.
// Nested timings overlap. Clip each interval to the in-flight highlight request,
// using renderer thread ticks exclusively, even when the main thread is preempted.
function rendererCpu(slices, start, end, version) {
	const stack = new Map(), result = {};
	for (const e of slices) {
		if (e.pid !== start.pid || e.tid !== start.tid || !Number.isFinite(e.tts)) continue;
		let name = e.name, from = e.tts, to = from + e.tdur;
		if (name.startsWith('ash.syntaxProbe.') && name.endsWith('.' + version)) {
			const match = /^ash\.syntaxProbe\.(\w+)(Start|End)\./.exec(name);
			if (!match) continue;
			name = match[1];
			if (match[2] === 'Start') {
				if (!stack.has(name)) stack.set(name, []);
				stack.get(name).push(from);
				continue;
			}
			to = from;
			from = stack.get(name)?.pop();
			if (from === undefined) continue;
		} else if (!['PrePaint', 'Paint', 'Layerize', 'Layout', 'UpdateLayoutTree'].includes(name)) continue;
		const us = Math.min(to, end.tts) - Math.max(from, start.tts);
		if (us > 0) result[name] = (result[name] ?? 0) + us / 1000;
	}
	return result;
}

async function traceBurst(page, run) {
	if (!traceCpu) return { version: await run() };
	const cdp = await page.context().newCDPSession(page);
	const events = new Map(), slices = [];
	const collect = ({ value }) => {
		for (const event of value) {
			if (event.name.startsWith('ash.syntaxProbe.')) events.set(event.name, event);
			if (timeline && (event.name.startsWith('ash.syntaxProbe.') || event.tdur !== undefined)) slices.push(event);
		}
	};
	cdp.on('Tracing.dataCollected', collect);
	try {
		await cdp.send('Tracing.start', { categories: timeline ? 'blink.user_timing,devtools.timeline' : 'blink.user_timing', transferMode: 'ReportEvents' });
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
		const phases = {};
		let previous = start;
		for (const stage of ['publish', 'localStart', 'localEnd', 'update', 'request', 'reply', 'ready']) {
			const mark = events.get('ash.syntaxProbe.' + stage + '.' + version);
			if (!mark) continue;
			assert.ok(mark.pid === start.pid && mark.tid === start.tid && mark.ts >= previous.ts && mark.tts >= previous.tts);
			const wallMs = (mark.ts - previous.ts) / 1000, threadCpuMs = (mark.tts - previous.tts) / 1000;
			phases[stage] = { wallMs, threadCpuMs, nonCpuMs: wallMs - threadCpuMs };
			previous = mark;
		}
		assert.ok(phases.publish && phases.update && phases.ready, JSON.stringify([...events.keys()]));
		const cpu = timeline && phases.reply ? rendererCpu(slices, events.get('ash.syntaxProbe.request.' + version), events.get('ash.syntaxProbe.reply.' + version), version) : undefined;
		return { version, renderer: { cpu, observedToReadyMs: (end.ts - start.ts) / 1000, threadCpuMs: (end.tts - start.tts) / 1000, phases } };
	} finally {
		cdp.off('Tracing.dataCollected', collect);
		await cdp.detach();
	}
}

// A distinct session opens the entire edited text and has no edit history.
// Compare the front end's certified rows and bracket pairs before doing any
// further input. This intentionally expensive check runs outside timing runs.
async function coldComparison(version) {
	const tree = model.tokenization.syntaxTree;
	const ranges = tree.visible.map(r => ({ startLineNumber: r.startLineNumber, endLineNumber: r.endLineNumberExclusive - 1 }));
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
	const cold = model.tokenization.createSyntaxTokenBackend(model);
	try {
		if (cold === tree || cold.execution !== 'rust') throw new Error('Expected a fresh native session');
		cold.setVisibleLines(ranges);
		await cold.whenReady(token);
		const [currentFacts, coldFacts] = await Promise.all([tree.getFacts(token), cold.getFacts(token)]);
		if (tree.modelVersion !== version || cold.modelVersion !== version || model.version !== version) throw new Error('Obsolete oracle');
		const captures = (backend, line) => backend.getTokenCaptures(line).map(t => [t.start, t.end, t.name, t.languageId]);
		const equivalent = (a, b, label) => {
			if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('Cold parse mismatch ' + label + ' at ' + version);
		};
		let rows = 0;
		for (const { startLineNumber, endLineNumber } of ranges) {
			for (let line = startLineNumber; line <= endLineNumber; line++) {
				if (!tree.hasAccurateTokensForLine(line) || !cold.hasAccurateTokensForLine(line)) throw new Error('Missing row ' + line);
				equivalent(captures(tree, line), captures(cold, line), 'tokens on line ' + line);
				rows++;
			}
			const range = { startLineNumber, startColumn: 1, endLineNumber, endColumn: model.getLineMaxColumn(endLineNumber) };
			equivalent(tree.getBracketPairs(range), cold.getBracketPairs(range), 'brackets');
		}
		for (const key of ['folds', 'symbols', 'diagnostics']) equivalent(currentFacts[key], coldFacts[key], key);
		return { version, rows, lines: model.getLineCount() };
	} finally { cold.dispose(); }
}

async function check(launchElectron, backend) {
	const userDataDirectory = join(root, backend);
	const workspaceDirectory = join(root, backend + '-workspace');
	mkdirSync(join(userDataDirectory, 'profile'), { recursive: true });
	mkdirSync(workspaceDirectory);
	writeFileSync(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({
		'editor.textBufferBackend': backend, 'editor.experimental.treeSitterTelemetry': true,
		// Only the separate DOM/RAF check requires text nodes in every frame.
		'editor.experimentalGpuAcceleration': tracePaint ? 'off' : 'on', 'editor.wordWrap': 'off',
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
	await page.evaluate(async ({ chunk, visibleLines, traceCpu, tracePaint, compareMicrotask }) => {
		const exports = await import(new URL('../../assets/' + chunk, location.href));
		const prototype = Object.values(exports).find(value => typeof value?.prototype?.registerViewModel === 'function')?.prototype;
		if (!prototype) throw new Error('Missing TextModel export in ' + chunk);
		const register = prototype.registerViewModel;
		prototype.registerViewModel = function (...args) {
			if (this.uri.path.endsWith('/' + window.fixture) && window.model !== this) {
				window.model = this;
				if (traceCpu || tracePaint) window.probeViewModel = args[0];
				// VS Code samples after the edit stack unwinds. Record that
				// checkpoint separately from Ash's synchronous readiness event.
				if (compareMicrotask) {
					const check = () => {
						if (this !== window.model || this.version !== window.target || window.microtaskReady !== undefined) return;
						for (let i = 1; i <= visibleLines; i++) {
							if (!this.tokenization.hasAccurateTokensForLine(i)) return;
						}
						window.microtaskReady = performance.now() - window.start;
					};
					this.onDidChangeContent(() => queueMicrotask(check));
					this.onDidChangeTokens(() => queueMicrotask(check));
				}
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
							if (window.initialInput?.version === this.version) window.initialInput.recoveryMs = window.recovery;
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
				window.initialInput ??= { version: window.target };
				if (traceCpu) { performance.mark('ash.syntaxProbe.start.' + window.target); window.traceSession(); }
				window.contentEventAt = undefined;
				window.microtaskReady = window.commonReady = window.firstLine = window.recovery = undefined;
			}
		}, true);
	}, { chunk, visibleLines, traceCpu, tracePaint, compareMicrotask });
	for (const n of sizes) {
		const name = 'test' + n + '.js';
		await page.evaluate(name => { window.fixture = name; window.model = window.initialInput = undefined; }, name);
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
		if (nativeOnly) await page.evaluate(() => {
			// Simulate an unavailable optional parser in this test document.
			// Keep the normal update, request, scheduling and paint paths live.
			const session = model.tokenization.syntaxTree.session;
			if (session.execution !== 'rust') throw new Error('Missing native syntax session');
			session.parseLocal = undefined;
		});
		if (tracePaint) await page.evaluate(row => {
			// Both fixtures can have the same function signature. The previous
			// tab can still own DOM nodes when the next model becomes active.
			const textOf = element => element.querySelectorAll('.view-line .stanza-editor-line-text')[row - 1]?.textContent?.replaceAll('\u00a0', ' ');
			const container = [...document.querySelectorAll('.view-lines')].find(element =>
				textOf(element) === model.getLineContent(row) && element.getClientRects().length);
			if (!container) throw new Error('No DOM text for the active fixture');
			window.paint = undefined;
			window.startupPaint = [];
			window.textObserver = new MutationObserver(() => {
				const version = model.version;
				if (version !== window.target || window.paint?.version === version) return;
				if (textOf(container) !== model.getLineContent(row)) return;
				const sample = window.paint = { version, domMs: performance.now() - window.start };
				if (window.startupPaint.length < 2) window.startupPaint.push(sample);
				const start = window.start;
				requestAnimationFrame(() => { sample.frameMs = performance.now() - start; });
			});
			window.textObserver.observe(container, { subtree: true, childList: true, characterData: true });
		}, editedLine);
		// Timing wrappers are confined to the separate CDP run. Mark the first
		// foreground request for this input, excluding later idle prefetch.
		if (traceCpu) await page.evaluate(timeline => {
			if (timeline) {
				const vm = window.probeViewModel;
				const view = vm.events._eventHandlers.find(h => h.prepareRenderPass);
				function watch(owner, key, label) {
					const original = owner[key];
					if (!original) throw new Error('Missing renderer probe ' + key);
					owner[key] = function (...args) {
						const version = window.target;
						if (!version || window.recovery !== undefined) return original.apply(this, args);
						performance.mark('ash.syntaxProbe.' + label + 'Start.' + version);
						try { return original.apply(this, args); }
						finally { performance.mark('ash.syntaxProbe.' + label + 'End.' + version); }
					};
				}
				watch(view, 'render', 'render');
				watch(vm, 'executeCursorInput', 'cursor');
				watch(vm.events, 'endEmitViewEvents', 'emit');
				if (view.controller.editContext.readBoundsOrigin) watch(view.controller.editContext, 'readBoundsOrigin', 'bounds');
				watch(view.viewLines, 'renderText', 'dom');
				if (view.viewLinesGpu) watch(view.viewLinesGpu, 'renderText', 'gpu');
			}

			const publish = model.publishTextChange;
			let requested;
			model.publishTextChange = function (change) {
				performance.mark('ash.syntaxProbe.publish.' + change.version);
				return publish.call(this, change);
			};
			let current;
			window.traceSession = () => {
				const session = model.tokenization.syntaxTree.session;
				if (current === session) return;
				current = session;
				const { update, request, parseLocal } = session;
				if (parseLocal) session.parseLocal = function (change, tokens, previousLine) {
					performance.mark('ash.syntaxProbe.localStart.' + change.version);
					try { return parseLocal.call(this, change, tokens, previousLine); }
					finally { performance.mark('ash.syntaxProbe.localEnd.' + change.version); }
				};
				session.update = function (change, priority) {
					performance.mark('ash.syntaxProbe.update.' + change.version);
					return update.call(this, change, priority);
				};
				session.request = function (...args) {
					const version = model.version;
					if (args[0] !== 'highlight' || version !== window.target || window.recovery !== undefined || requested === version) return request.apply(this, args);
					requested = version;
					performance.mark('ash.syntaxProbe.request.' + version);
					const response = request.apply(this, args);
					void response.then(() => performance.mark('ash.syntaxProbe.reply.' + version), () => undefined);
					return response;
				};
			};
		}, timeline);
		// A cold facts traversal is long enough to exercise a second, uncached
		// viewport on the same revision. Verify overlap with measured times.
		const overlap = probeOverlap && n === sizes.at(-1) ? await page.evaluate(async n => {
			const tree = model.tokenization.syntaxTree;
			const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
			await tree.whenReady(token);
			const version = model.version;
			const pending = tree.getFacts(token);
			await new Promise(resolve => setTimeout(resolve, 25));
			const start = performance.now();
			tree.refreshRange(n - 23, n);
			await tree.whenReady(token);
			const ready = performance.now();
			if (!tree.hasAccurateTokensForLine(n) || !tree.getTokenCaptures(n).length) throw new Error('Missing tail viewport');
			await pending;
			if (version !== model.version || tree.modelVersion !== version) throw new Error('Obsolete overlap sample');
			const events = name => performance.getEntriesByName('ash.treeSitter.' + name).map(e => e.detail)
				.filter(e => e.model === model.uri.path && e.version === version && e.completed);
			const viewport = events('query').find(e => e.requestedAt >= start);
			const facts = events('facts').at(-1);
			if (!viewport || !facts || facts.sessionId !== viewport.sessionId) throw new Error('Missing same-session measurements');
			// Even allowing all unmeasured transport time on either side of
			// the handler, the whole viewport must fit inside its execution.
			const duration = facts.server.finishedMs - facts.server.handlerMs;
			const latestStart = facts.receivedAt - duration;
			const earliestEnd = facts.dispatchedAt + facts.server.finishedMs;
			if (!(latestStart < start && ready < earliestEnd)) {
				throw new Error('Unproven overlap: ' + JSON.stringify({ start, ready, facts, viewport }));
			}
			return { viewportMs: ready - start, factsMs: duration, viewport, facts };
		}, n) : undefined;
		let version = await page.evaluate(() => model.version);
		const samples = [];
		const domSamples = [];
		const paths = { wasm: 0, native: 0, reuse: 0 };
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
			if (tracePaint) {
				try {
					await page.waitForFunction(v => window.paint?.version === v && window.paint.frameMs !== undefined, version, { timeout: 3000 });
				} catch (error) {
					console.error(await page.evaluate(row => ({ paint: window.paint, target: window.target, text: model.getLineContent(row),
						visible: [...document.querySelectorAll('.view-lines')].map(v => v.querySelectorAll('.view-line .stanza-editor-line-text')[row - 1]?.textContent) }), editedLine));
					throw error;
				}
			}
			const row = await page.evaluate(({ previous, scenario, memberEdit, expressionOperator }) => {
				const tree = model.tokenization.syntaxTree;
				if (tree.modelVersion !== model.version) throw new Error('Obsolete viewport');
				if (memberEdit) {
					const line = model.getLineContent(2);
					const properties = tree.getTokenCaptures(2).filter(token => token.name === 'property');
					if (properties.length !== 1 || line.slice(properties[0].start, properties[0].end) !== line.split('.')[1].split(' ')[0]) {
						throw new Error('The edited member capture does not match the new text');
					}
				} else if (expressionOperator) {
					const line = model.getLineContent(2);
					const captures = tree.getTokenCaptures(2).map(t => [t.name, line.slice(t.start, t.end)]);
					const variable = ['variable', line.match(/\bcountx+\b/)?.[0]];
					const operand = scenario === 'call'
						? [['function', 'abs'], ['punctuation.bracket', '('], variable, ['punctuation.bracket', ')']] : [variable];
					const expected = [['keyword', 'return'], ['variable', 'input'], ['punctuation.delimiter', scenario === 'optional' ? '?.' : '.'], ['property', 'price'],
						['operator', expressionOperator], ...operand, ['operator', '+'],
						['number', String(model.getLineCount())], ['punctuation.delimiter', ';']];
					if (JSON.stringify(captures) !== JSON.stringify(expected)) throw new Error('Incorrect expression ' + JSON.stringify(captures));
				} else if (scenario === 'literal' || scenario.startsWith('comment')) {
					const line = scenario === 'literal' || scenario === 'commentBody' ? 2 : 1;
					const name = scenario === 'literal' ? 'string' : 'comment';
					if (!tree.getTokenCaptures(line).some(t => t.name === name && model.getLineContent(line).slice(t.start, t.end).includes('x'))) {
						throw new Error('Missing edited ' + name);
					}
					if (scenario === 'commentBody' || scenario === 'commentCode') {
						const code = model.getLineContent(line + 1);
						const tail = tree.getTokenCaptures(line + 1);
						if (tail[0]?.name !== 'comment' || tail[0].end !== code.indexOf('*/') + 2 ||
							!tail.some(t => t.name === 'keyword' && code.slice(t.start, t.end) === 'const')) throw new Error('Lost code after comment');
					}
				} else if (scenario === 'toggle' || scenario === 'prefix') {
					const line = model.getLineContent(1);
					const tokens = tree.getTokenCaptures(1);
					const hasDeclaration = tokens.some(t => t.start === 0 && t.end === 5 && line.slice(t.start, t.end) === 'const');
					if (hasDeclaration !== line.startsWith('const') ||
						!tokens.some(t => t.name === 'number' && line.slice(t.start, t.end) === String(model.getLineCount()))) {
						throw new Error('Declaration or numeric capture does not match the edited line');
					}
				}
				const events = performance.getEntriesByName('ash.treeSitter.query').map(e => e.detail)
					.filter(e => e.model === model.uri.path && e.version > previous);
				const factsAttempts = performance.getEntriesByName('ash.treeSitter.facts').map(e => e.detail)
					.filter(e => e.model === model.uri.path && e.version > previous)
					.map(({ version, completed, cancellation }) => ({ version, completed, cancellation }));
				const query = events.find(e => e.version === model.version && e.completed);
				const local = performance.getEntriesByName('ash.treeSitter.local').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version && e.completed);
				const reuse = performance.getEntriesByName('ash.treeSitter.reuse').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version && e.completed);
				const parse = performance.getEntriesByName('ash.treeSitter.parse').map(e => e.detail)
					.find(e => e.model === model.uri.path && e.version === model.version);
				const firstLineMs = window.firstLine;
				const parseMs = reuse ? undefined : local?.duration ?? parse?.duration ?? 0;
				return { inputAt: window.start, observedAt: window.observedAt, contentEventAt: window.contentEventAt, paint: window.paint,
					visibleAt: window.start + window.recovery, local, reuse, factsAttempts,
					commonMs: window.commonReady, microtaskMs: window.microtaskReady, firstLineMs, parseMs, version: model.version, rust: !!model.getTextBuffer().rust, recoveryMs: window.recovery,
					cancelledOrStale: events.filter(e => !e.completed).length, query };
			}, { previous, scenario, memberEdit, expressionOperator });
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
				// The toggle fixture alternates a stray identifier at byte zero
				// and its repair. A reply for the preceding edit has the opposite state.
				const malformed = scenario === 'prefix' || (scenario === 'toggle' && ((round + 1) * keys) % 2 === 1);
				assert.equal(observed.diagnostics, malformed ? 1 : 0);
				if (memberEdit || expressionOperator) {
					assert.equal(observed.symbols, 1);
					assert.equal(observed.folds, 1);
				}
				Object.assign(row, observed);
			}
			if (compareMicrotask) assert.ok(Number.isFinite(row.microtaskMs) && row.microtaskMs >= 0);
			assert.equal(row.rust, backend === 'rust');
			if (row.local) {
				if (traceCpu) assert.ok(measured.renderer.phases.localEnd && !measured.renderer.phases.request);
				assert.equal(row.local.execution, 'wasm');
				assert.ok(row.local.localParser === 'rust' || row.local.localParser === 'tree-sitter');
				if (row.reuse || row.query) {
					// Retain the synchronous session and timestamps as well as
					// the competing request, even when the run must be rejected.
					throw new Error('Ambiguous recovery ' + JSON.stringify(row));
				}
				assert.ok(row.local.requestedAt >= row.inputAt && row.local.appliedAt >= row.local.requestedAt);
			} else {
				assert.equal((row.reuse ?? row.query)?.execution, 'rust');
			}
			if (n === sizes.at(-1) && (scenario === 'commentFar' || scenario === 'commentLong')) {
				assert.ok(row.local, 'Expected a local parse inside the verified block comment at version ' + version);
			}
			if (requireLocal) assert.ok(row.local, 'Expected a fresh in-process parse for ' + backend + ' version ' + version);
			if (nativeOnly) {
				assert.ok(!row.reuse && !row.local && row.query?.completed && row.query.version === version && row.query.server);
				row.nativeOnly = true;
			}
			if (row.query?.highlightBaseRevision !== undefined) {
				assert.equal(row.query.highlightBaseRevision, version - 1);
				assert.equal(row.query.returnedRows, 1);
			}
			if (traceCpu && row.query) assert.ok(measured.renderer.phases.request && measured.renderer.phases.reply);
			assert.ok(row.inputAt <= row.observedAt && row.inputAt <= row.contentEventAt);
			const { requestedAt, dispatchedAt, receivedAt, appliedAt, server } = row.local ?? row.reuse ?? row.query;
			if (server) {
				assert.ok(row.inputAt <= requestedAt && requestedAt <= dispatchedAt && dispatchedAt <= receivedAt && receivedAt <= appliedAt);
				assert.ok(0 <= server.admittedMs && server.admittedMs <= server.executingMs && server.executingMs <= server.handlerMs
					&& server.handlerMs <= server.preparedMs && server.preparedMs <= server.finishedMs);
				assert.ok(server.threadCpuMs === null || server.threadCpuMs >= 0);
			}
			if (appliedAt !== undefined) assert.ok(appliedAt <= row.visibleAt + 0.001);
			assert.equal(row.version, version);
			assert.ok(Number.isFinite(row.commonMs) && Number.isFinite(row.recoveryMs) && row.firstLineMs <= row.recoveryMs);
			if (oracle) row.oracle = await page.evaluate(coldComparison, version);
			console.log(JSON.stringify({ backend, scenario, n, round, renderer: measured.renderer, ...row }));
			samples.push(row.recoveryMs);
			if (tracePaint) domSamples.push(row.paint.domMs);
			paths[row.local ? 'wasm' : row.reuse ? 'reuse' : 'native']++;
		}
		samples.sort((a, b) => a - b);
		if (tracePaint) await page.evaluate(() => window.textObserver.disconnect());
		// Check the frame after the last edit, outside the timing loop. A row
		// mutation alone does not guarantee that the caret followed the edit.
		const caret = tracePaint && audit ? await page.evaluate(async () => {
			await new Promise(requestAnimationFrame);
			const vm = window.probeViewModel;
			const view = vm.events._eventHandlers.find(h => h.prepareRenderPass);
			const cursor = view.viewCursors.getLastRenderData()[0];
			if (!cursor?.position.equals(vm.getPrimaryCursorState().viewState.position)) throw new Error('Stale cursor');
			const box = cursor.domNode.getBoundingClientRect();
			const bounds = view.domNode.domNode.getBoundingClientRect();
			if (!box.height || box.right < bounds.left || box.left > bounds.right || box.bottom < bounds.top || box.top > bounds.bottom) {
				throw new Error('Cursor outside editor ' + JSON.stringify({ box, bounds }));
			}
			return { ...cursor.position, scrollLeft: view.currentLayout.scrollPosition.left };
		}) : undefined;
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
		// The first two keys are outside the steady-state sample. Surface
		// activation costs and superseded first inputs rather than hiding them.
		const initialInput = await page.evaluate(() => {
			const { version, recoveryMs } = window.initialInput;
			const operation = ['local', 'reuse', 'query'].find(name =>
				performance.getEntriesByName('ash.treeSitter.' + name).some(({ detail }) =>
					detail.model === model.uri.path && detail.version === version && detail.completed));
			return { version, recoveryMs, operation, startupPaint: window.startupPaint };
		});
		if (tracePaint) assert.deepEqual(initialInput.startupPaint.map(sample => sample.version), [initialInput.version, initialInput.version + 1]);
		let dom;
		if (tracePaint && keys === 1) {
			const all = [...initialInput.startupPaint.map(sample => sample.domMs), ...domSamples];
			assert.ok(all.every(Number.isFinite));
			const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
			dom = { keys: all.length, firstMs: all[0], first13P95: all.length >= 13 ? p95(all.slice(0, 13)) : undefined,
				allP95: p95(all), steadyP95: p95(domSamples) };
		}
		console.log(JSON.stringify({ backend, scenario, n, rounds, keys, structureAudit, caret, overlap, initialInput, dom, paths, p95: samples[Math.ceil(rounds * 0.95) - 1] }));
	}
}

try {
	const outfile = join(root, 'launch.mjs');
	symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'junction');
	await build({ entryPoints: ['test/automation/playwrightElectron.ts'], platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile });
	const { launchElectron } = await import(pathToFileURL(outfile).href);
	const backends = process.argv.includes('--rust-first') ? ['rust', 'typescript'] : ['typescript', 'rust'];
	for (const backend of backends) {
		abort.signal.throwIfAborted();
		try {
			await check(launchElectron, backend);
		} finally {
			await running?.close();
			running = undefined;
		}
	}
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 12 });
}

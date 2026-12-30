// Measure the production Sessions editor in a disposable Chromium profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import sirv from 'sirv';
import { build } from 'vite';
import { formula } from './fixtures.mjs';

const option = name => process.argv.find(x => x.startsWith('--' + name + '='))?.slice(name.length + 3);
const buildDir = option('build');
const before = option('before');
const after = option('after');
const smoke = process.argv.includes('--smoke');
const persistence = process.argv.includes('--persistence');
const opening = process.argv.includes('--opening');

// Insert the same timing probes into both bundles. No production code depends on them.
function probes() {
	return {
		name: 'sheet-editor-timings', enforce: 'pre',
		transform(source, id) {
			const patch = (pattern, replacement) => {
				const next = source.replace(pattern, replacement);
				if (next === source) throw new Error('Missing timing hook in ' + id + ' for ' + pattern);
				source = next;
			};
			if (id.endsWith('/artifactExamples.contribution.ts')) {
				patch(': { rows }), createdAt:', ': { rows: window.sheetSeed() }), createdAt:');
			} else if (id.endsWith('/sheetEditorWidget.ts')) {
				patch('this.grid.refresh(reset);', 'window.sheetMark("refresh"); $& window.sheetMark("refreshed");');
				patch('this.grid = this._register(new SheetGrid', 'window.editorModel = source; $&');
				patch('if (!typing || !this.typing)', 'window.sheetMark("snapshotStart"); $&');
				patch('this.typing = typing;', 'window.sheetMark("snapshotEnd"); $&');
				patch('this.pasteText(text);', '{ $& window.sheetMark("handler"); }');
			} else if (id.endsWith('/sheetGrid.ts')) {
				if (source.includes('private refreshNumbers(): boolean')) {
					patch('private refreshNumbers(): boolean {', '$& const t = performance.now(); try {');
					patch(/\n\t}\n\n\t(?:render\(\): void|private viewportChanged\(\): boolean) {/, '\n\t\t} finally { window.sheetRendered(t, true); }$&');
				}
				patch('render(): void {\n\t\tthis.size();', 'render(): void {\n\t\tconst gridStart = performance.now(); this.size();');
				patch(/\n\t}\n\n\tprivate occupiedColumns/, '\n\t\twindow.sheetRendered(gridStart);$&');
			} else if (id.endsWith('/sheetWorkerClient.ts')) {
				patch('private async preload(): Promise<void> {', '$& window.openMark("preload");');
				patch(/if \(!this\.isDisposed\) (?:await this\.client\.proxy\.\$start\(module\)|this\.port\.send\(\{ kind: 'start', module \}\));/, 'window.openMark("compiled"); $&');
				patch('const packet = this.packets.encode(update);', 'if (update.kind === "open") window.openMark("packet"); $& if (update.kind === "open") window.openMark("sent", packet.byteLength);');
				patch('this.calculation.publish(this.results);', '$& window.sheetMark("computed"); window.openMark("published");');
			} else if (id.endsWith('/sheetsEditor.ts')) {
				patch('this.worker.prepare();', 'window.openMark("editor"); $&');
			} else if (id.endsWith('/sheetFormula.ts')) {
				patch('private scanOpening(): void {', '$& globalThis.openMark?.("scan");');
				patch('this.openingCount = count;', '$& globalThis.openMark?.("scanned");');
			} else if (id.endsWith('/sheetWasmWorker.ts')) {
				patch('const Core = await this.ready;', 'globalThis.openTimes = { requested: performance.now() }; $& globalThis.openTimes.ready = performance.now();');
				patch('sheet.begin(new Uint8Array(packet));', 'if (metadata) globalThis.openTimes.begin = performance.now(); $& if (metadata) globalThis.openTimes.begun = performance.now();');
				patch('return sheet.finish().buffer as ArrayBuffer;', 'if (metadata) globalThis.openTimes.stepped = performance.now(); const result = sheet.finish().buffer; if (metadata) globalThis.openTimes.finished = performance.now(); return result;');
			} else if (id.endsWith('/artifactDraftService.ts') && id.includes('/artifact/browser/')) {
				patch('private async restore(): Promise<void> {', '$& if (this.kind === "sheet") window.openMark("directory");');
				patch('for (const entry of entries) {', 'if (this.kind === "sheet") window.openMark("listed"); $&');
				if (source.includes('private async readDraft(')) {
					patch('const { content: raw, revision } = await this.files.readFile(resource);', 'if (this.kind === "sheet") window.openMark("lookup"); $&');
					patch('const value: unknown = JSON.parse(raw);', 'if (this.kind === "sheet") window.openMark("head"); $&');
					patch('snapshot = JSON.parse(file.content);', 'if (this.kind === "sheet") window.openMark("snapshot"); $&');
					patch('const content = codec.read(value, snapshot);', 'if (this.kind === "sheet") window.openMark("decode"); $&');
					patch('if (ref) this.snapshots.set(draft, ref);', 'if (this.kind === "sheet") window.openMark("decoded"); $&');
				}
				patch('this.pending.add(draft);', '$& if (draft.kind === "sheet") window.sheetMark("queued");');
				patch('private async writePending(): Promise<void> {', '$& if (this.kind === "sheet") window.sheetMark("flush");');
				patch(/const (?:content|\{ header, prepared \}) = this\.serialize\(draft\);/, 'if (draft.kind === "sheet") window.sheetMark("serialize"); $& if (draft.kind === "sheet") window.sheetMark("encoded");');
				const read = source.includes('private async readDraft(')
					? 'async () => (await this.readDraft(draft.id, resource)).rows'
					: '() => this.files.readFile(resource)';
				patch('draft.revision = result.revision;', '$& if (draft.kind === "sheet") { window.readSheet = ' + read + '; window.sheetMark("saved"); }');
			} else if (id.endsWith('/indexedDBFileSystemProvider.ts')) {
				patch('public async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {',
					'$& if (resource.path.includes("/sheets/")) { window.sheetMark("indexedDB"); if (window.sample) window.sample.writes.push(bytes.byteLength); }');
			} else return;
			return source;
		},
	};
}

if (buildDir) {
	await build({
		configFile: resolve('test/integration/browser/vite.config.ts'), plugins: [probes()], worker: { plugins: () => [probes()] },
		logLevel: 'error', build: { outDir: resolve(buildDir), emptyOutDir: false }
	});
} else {
	assert.ok(before && after, 'Build both editor bundles first');
	await run();
}

function install({ count, growth, scenario }) {
	window.sheetSeed = () => growth ? [['']] : Array.from({ length: count }, (_, i) => scenario === 'legacy'
		? [String(1 + (i + 1) % 97), '=ROUND(A' + (i + 1) + '/3,2)+ABS(A' + (i + 1) + '*4)']
		: [String(i + 300), '=A' + (i + 1) + '*2']);
	const cell = key => document.querySelector('.ash-sheets-editor .ash-sheet-grid textarea[aria-label="Cell ' + key + '"]');
	const boot = window.boot = {};
	window.openMark = (name, bytes) => {
		if (!scenario || boot[name] !== undefined) return;
		boot[name] = performance.now();
		if (bytes) boot.bytes = bytes;
		if (name === 'published') {
			const frame = () => {
				const a = cell('A1'), b = cell('B1');
				if (a?.value === (scenario === 'journal' ? '7' : '2') && b?.value === (scenario === 'journal' ? '30.33' : scenario === 'exception' ? '10' : '8.67')
					&& !a.closest('[role="grid"]').hasAttribute('aria-busy')) {
					boot.resultFrame = performance.now();
					requestAnimationFrame(() => boot.paint = performance.now());
				} else requestAnimationFrame(frame);
			};
			if (performance.getEntriesByType('navigation')[0].type === 'reload') requestAnimationFrame(frame);
		}
	};
	window.sheetMark = name => {
		const sample = window.sample;
		if (sample && sample.start !== undefined) sample[name] = performance.now() - sample.start;
	};
	window.sheetRendered = (start, patch = false) => {
		const s = window.sample;
		if (!s || s.start === undefined) return;
		if (patch) s.patches++;
		else s.renders++;
		s.grid += performance.now() - start;
	};
	window.arm = (key, first, second) => {
		const s = window.sample = { key, first, second, writes: [], renders: 0, patches: 0, grid: 0 };
		function frame() {
			if (s !== window.sample) return;
			const a = cell('A1'), b = cell('B1');
			if (a?.value === first && s.firstFrame === undefined) {
				s.firstFrame = performance.now() - s.start;
				requestAnimationFrame(() => s.firstPaint = performance.now() - s.start);
			}
			if (a?.value === first && b?.value === second && !a.closest('[role="grid"]').hasAttribute('aria-busy')) {
				s.resultFrame = performance.now() - s.start;
				requestAnimationFrame(() => s.paint = performance.now() - s.start);
			} else requestAnimationFrame(frame);
		}
		window.addEventListener('keydown', function handler(event) {
			if (event.key.toLowerCase() !== key) return;
			window.removeEventListener('keydown', handler, true);
			s.start = performance.now();
			requestAnimationFrame(frame);
		}, true);
	};
	window.addEventListener('paste', event => {
		if (!window.sample) return;
		window.sample.trusted = event.isTrusted;
		window.sheetMark('paste');
	}, true);
}

async function serverAt(dir) {
	const server = createServer(sirv(resolve(dir), { etag: true }));
	await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
	return { url: 'http://127.0.0.1:' + server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

async function open(browser, url, count, growth, changed, scenario) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	await page.addInitScript(install, { count, growth, scenario });
	await page.goto(url + '/sessions.html?artifacts&artifactExamples');
	const a1 = page.locator('.ash-sheets-editor:visible .ash-sheet-grid textarea[aria-label="Cell A1"]');
	const show = async (restore = false) => {
		await page.waitForSelector('body[data-ready=true]');
		if (!await a1.isVisible()) {
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
			await page.locator('.ash-artifacts-card.sheet[data-artifact-workspace="sheet:b0b272fa-4d83-4ae6-b20d-438e8b2ebc05"]').click();
		}
		if (!restore) await a1.click();
		await page.waitForSelector('.ash-sheets-editor:visible .ash-sheet-grid:not([aria-busy])');
	};
	await show();

	// Keep assertion and full-file verification work outside the measured interval.
	async function measure(operation) {
		if (!process.argv.includes('--metrics')) return operation();
		const cdp = await context.newCDPSession(page);
		const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
		try {
			await cdp.send('Performance.enable');
			const initial = await metrics();
			const sample = await operation();
			const end = await metrics();
			sample.renderer = await page.evaluate(() => ({
				width: innerWidth, height: innerHeight, scale: devicePixelRatio,
				elements: document.getElementsByTagName('*').length,
				rows: document.querySelectorAll('.ash-sheets-editor .ash-sheet-row').length,
				cells: document.querySelectorAll('.ash-sheets-editor .ash-sheet-cell').length,
			}));
			for (const name of ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration']) {
				const difference = end[name] - initial[name];
				assert.ok(difference >= 0, name + ' missing or reset');
				sample.renderer[name] = name.endsWith('Duration') ? difference * 1000 : difference;
			}
			return sample;
		} finally {
			await cdp.detach();
		}
	}

	async function edit(action, pass) {
		const undo = action === 'undo';
		const paste = action === 'paste';
		const first = undo ? (growth ? '' : '300') : String(1 + pass);
		const second = undo ? (growth ? '' : '600') : String(Math.round(Number(first) / 3 * 100) / 100 + Number(first) * 4);
		await page.bringToFront();
		await a1.click();
		if (paste) {
			const text = Array.from({ length: changed }, (_, i) => (1 + (i + pass) % 97) + '\t' + formula('mixed', i, 4)).join('\n');
			await page.evaluate(value => navigator.clipboard.writeText(value), text);
		}
		await page.evaluate(args => window.arm(...args), [paste ? 'v' : 'z', first, second]);
		const sample = await measure(async () => {
			await page.keyboard.press(paste ? 'ControlOrMeta+v' : undo ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z');
			try {
				await page.waitForFunction(() => window.sample.paint !== undefined && window.sample.saved !== undefined, null, { timeout: 8000 });
			} catch (e) {
				console.error(action, errors, await page.evaluate(() => [window.sample, document.activeElement?.outerHTML.slice(0, 200), window.editorModel?.rows.slice(0, 2), window.ashSessionsIntegration.errors]));
				throw e;
			}
			return page.evaluate(() => {
				const s = window.sample;
				window.sample = undefined;
				return s;
			});
		});
		if (paste) {
			assert.equal(sample.trusted, true);
			for (const field of ['handler', 'computed', 'queued', 'snapshotStart', 'snapshotEnd', 'flush', 'serialize', 'encoded', 'indexedDB', 'firstPaint']) {
				assert.ok(Number.isFinite(sample[field]), field + ' missing ' + JSON.stringify(sample));
			}
			sample.snapshot = sample.snapshotEnd - sample.snapshotStart;
			sample.delay = sample.flush - sample.queued;
			sample.saveWork = sample.saved - sample.flush;
			sample.stringify = sample.encoded - sample.serialize;
		}
		sample.bytes = sample.writes.reduce((sum, n) => sum + n, 0);
		sample.total = Math.max(sample.paint, sample.saved);
		await check(undo, pass, true);
		return sample;
	}

	async function check(undo, pass, saved, edited) {
		await page.evaluate(async ({ count, growth, changed, undo, pass, saved, edited }) => {
			const book = window.editorModel;
			const file = saved ? await window.readSheet() : book.rows;
			const disk = Array.isArray(file) ? file : JSON.parse(file.content).rows;
			const n = undo && growth ? 1 : count;
			if (disk.length !== n || book.rows.length !== n || book.columnCount !== (undo && growth ? 1 : 2)) throw Error('Incorrect dimensions');
			for (let i = 0; i < n; i++) {
				const original = undo || i >= changed;
				const input = edited === 'journal' && !i ? '7' : original ? (growth ? '' : String(300 + i)) : String(1 + (i + pass) % 97);
				const ref = 'A' + (i + 1);
				const exception = edited === 'exception' && !i;
				const raw = exception ? '=A1*5' : original ? (growth ? undefined : '=' + ref + '*2') : '=ROUND(' + ref + '/3,2)+ABS(' + ref + '*4)';
				for (const row of [book.rows[i], disk[i]]) if (row[0] !== input || row[1] !== raw) throw Error('Wrong raw data at ' + i);
				const want = exception ? 10 : original ? Number(input) * 2 : Math.round(Number(input) / 3 * 100) / 100 + Number(input) * 4;
				const value = Number(book.calculation.display(i, 1));
				if (raw && (!Number.isFinite(value) || Math.abs(value - want) > 1e-8)) throw Error('Wrong output at ' + i);
			}
		}, { count, growth, changed, undo, pass, saved, edited });
		assert.deepEqual(errors, []);
	}

	return {
		edit, async seed() {
			if (scenario !== 'legacy') await edit('paste', 1);
			if (scenario === 'library') {
				// Five independent, unselected workbook files sort ahead of the open one.
				await page.evaluate(async () => {
					const id = window.editorModel.id;
					const db = await new Promise((resolve, reject) => {
						const request = indexedDB.open('ash-user-data-files');
						request.onsuccess = () => resolve(request.result);
						request.onerror = () => reject(request.error);
					});
					try {
						await new Promise((resolve, reject) => {
							const tx = db.transaction('files', 'readwrite');
							const files = tx.objectStore('files');
							const keys = files.getAllKeys();
							let copied = 0;
							keys.onsuccess = () => {
								for (const path of keys.result.filter(k => k.includes('/sheets/' + id + '.'))) {
									const entry = files.get(path);
									entry.onsuccess = () => {
										for (let i = 0; i < 5; i++) {
											files.add(entry.result, path.replace(id, String(i) + id.slice(1)));
											copied++;
										}
									};
								}
							};
							tx.onabort = () => reject(tx.error);
							tx.oncomplete = () => copied === 10 ? resolve() : reject(Error('Unexpected snapshot file count'));
						});
					} finally { db.close(); }
				});
			}
			if (scenario === 'journal' || scenario === 'exception') {
				if (scenario === 'journal') {
					await a1.click();
					await page.evaluate(() => window.arm('7', '7', '30.33'));
					await page.keyboard.press('7');
				} else {
					await page.locator('.ash-sheets-editor:visible textarea[aria-label="Cell B1"]').click();
					await page.evaluate(() => window.arm('=', '2', '10'));
					await page.keyboard.type('=A1*5');
				}
				await page.keyboard.press('Enter');
				await page.waitForFunction(() => window.sample.saved !== undefined && window.sample.paint !== undefined, null, { timeout: 8000 });
				await check(false, 1, true, scenario);
			}
		}, async load() {
			await page.bringToFront();
			const s = await measure(async () => {
				await page.reload();
				await show(true);
				try {
					await page.waitForFunction(() => window.boot.paint !== undefined, null, { timeout: 8000 });
				} catch (error) {
					console.error(errors, await page.evaluate(() => [window.boot, window.editorModel?.rows.slice(0, 2)]));
					throw error;
				}
				return page.evaluate(() => window.boot);
			});
			const worker = page.workers().find(w => w.url().includes('sheetCalculationWorkerMain'));
			if (worker) s.wasm = await worker.evaluate(() => globalThis.openTimes);
			const start = Math.min(s.directory ?? Infinity, s.lookup ?? Infinity, s.preload ?? Infinity, s.editor);
			for (const field of ['head', 'decode', 'decoded', 'editor', 'packet', 'sent', 'bytes', 'published', 'paint']) {
				assert.ok(Number.isFinite(s[field]), field + ' missing ' + JSON.stringify(s));
			}
			assert.equal(s.snapshot !== undefined, scenario !== 'legacy');
			await check(false, 1, false, scenario);
			return {
				...s, start, listTime: s.listed === undefined ? 0 : s.listed - s.directory, restoreTime: s.editor - start,
				decodeTime: s.decoded - s.decode, scanTime: s.scan === undefined ? 0 : s.scanned - s.scan,
				encodeTime: s.sent - s.packet, workerTime: s.published - s.sent,
				editorTime: s.paint - s.editor, total: s.paint - start
			};
		}, async reopen(pass) {
			await page.reload();
			await show();
			await check(false, pass, false);
			const address = page.getByRole('textbox', { name: 'Go to cell' });
			await address.fill('B' + count);
			await address.press('Enter');
			const last = page.locator('.ash-sheets-editor:visible textarea[aria-label="Cell B' + count + '"]');
			await last.waitFor();
			const n = 1 + (count - 1 + pass) % 97;
			assert.equal(Number(await last.inputValue()), changed < count ? (count + 299) * 2 : Math.round(n / 3 * 100) / 100 + n * 4);
		}, close: () => context.close()
	};
}

async function run() {
	const engines = { before: await serverAt(before), after: await serverAt(after) };
	const browser = await chromium.launch();
	const rounds = smoke ? 1 : Number(option('rounds') || 5);
	const trials = [], warmups = [];
	try {
		for (const count of smoke || option('count') ? [Number(option('count') || 10000)] : [10_000, 50_000, 100_000]) {
			const scenarios = opening ? ['legacy', 'snapshot', 'journal', 'exception', 'library'] : persistence ? ['row', 'block', 'replace', 'grow'] : ['replace', 'grow'];
			for (const scenario of option('scenario')?.split(',') ?? scenarios) {
				if (opening) {
					const editors = {};
					for (const [key, server] of Object.entries(engines)) {
						editors[key] = await open(browser, server.url, count, scenario !== 'legacy', count, scenario);
						await editors[key].seed();
					}
					for (let round = smoke ? 0 : -1; round < rounds; round++) {
						for (const engine of round % 2 ? ['after', 'before'] : ['before', 'after']) {
							const load = await editors[engine].load();
							(round >= 0 ? trials : warmups).push({ count, scenario, round, engine, load });
							console.error(count, scenario, round, engine, load.bytes, ...['listTime', 'restoreTime', 'decodeTime', 'scanTime', 'encodeTime', 'workerTime', 'editorTime', 'total', 'paint'].map(k => load[k].toFixed(1)));
						}
					}
					for (const editor of Object.values(editors)) await editor.close();
					continue;
				}
				const growth = scenario === 'grow';
				const changed = scenario === 'row' ? 1 : scenario === 'block' ? 512 : count;
				const editors = {};
				for (const [key, server] of Object.entries(engines)) editors[key] = await open(browser, server.url, count, growth, changed);
				for (let round = smoke ? 0 : -1; round < rounds; round++) {
					const keys = (round % 2 ? ['after', 'before'] : ['before', 'after']);
					for (const engine of keys) {
						const pass = 1 + (round + 1) * 3;
						const editor = editors[engine];
						const paste = await editor.edit('paste', pass);
						const undo = await editor.edit('undo', pass);
						(round >= 0 ? trials : warmups).push({ count, growth, scenario, changed, round, engine, paste, undo });
						if (round >= 0 && !smoke && changed < count && engine === 'after') {
							for (const sample of [paste, undo]) {
								assert.equal(sample.writes.length, 1);
								assert.ok(sample.bytes < (changed === 1 ? 1024 : 32768));
							}
						}
						if (round + 1 === rounds) {
							await editor.edit('redo', pass);
							await editor.reopen(pass);
						}
						console.error(count, scenario, round, engine, paste.bytes, ...['snapshot', 'grid', 'handler', 'computed', 'paint', 'delay', 'saveWork', 'total'].map(k => paste[k].toFixed(1)));
					}
				}
				for (const editor of Object.values(editors)) await editor.close();
			}
		}
		console.log(JSON.stringify({ chromium: browser.version(), cpu: cpus()[0].model, rounds, warmups, trials }, null, 2));
	} finally {
		await browser.close();
		for (const server of Object.values(engines)) server.close();
	}
}

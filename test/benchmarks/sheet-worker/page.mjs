import { rangeFixture } from './ranges.mjs';
import { formula as expression } from './fixtures.mjs';
import { WebWorkerService } from '../../../src/ash/platform/webWorker/browser/webWorkerServiceImpl.ts';
import { readSheetDelta } from '../../../src/ash/sessions/contrib/sheets/common/sheetPacket.ts';
import { PackedSheetPort, SheetWorkerClient } from '../../../src/ash/sessions/contrib/sheets/browser/sheetWorkerClient.ts';
import { parseTableText } from '../../../src/ash/sessions/common/delimitedText.ts';
import { WorkbookModel } from '../../../src/ash/sessions/contrib/sheets/common/workbookModel.ts';
import { SheetCalculation, displayScalar, translateFormula } from '../../../src/ash/sessions/contrib/sheets/common/sheetFormula.ts';
import { cellAddress } from '../../../src/ash/sessions/contrib/sheets/common/sheetCells.ts';
import { createWorksheet } from '../../../src/ash/sessions/contrib/sheets/common/worksheet.ts';

// Both TSV clients use their own clipboard implementation. The older fill baseline predates that module.
const { SheetBlock, SheetPaste } = __TEMPLATES__ && (__TSV__ || !__PREVIOUS__)
	? await import('../../../src/ash/sessions/contrib/sheets/common/sheetFill.ts') : {};
const now = () => performance.timeOrigin + performance.now();

// Exclude fixture generation, DOM work and correctness checks. Only the
// fill and clipboard benchmarks include the model write in their timers.
window[__TRIAL__] = async ({ engine, count, family, round, smoke, ranges, transport, rewrite, packing }) => {
	if (engine === 'js' && !__PREVIOUS__) {
		const { loadSheetRuntime } = await import('../../../src/ash/sessions/contrib/sheets/common/sheetRuntime.ts');
		await loadSheetRuntime();
	}
	let factor = 2;
	const formula = i => expression(family, i, factor);
	const range = ranges ? rangeFixture(count, family) : undefined;
	const rows = range?.rows ?? Array.from({ length: count }, (_, i) => [String(i + (__TEMPLATES__ ? 300 : 1)), formula(i)]);
	const book = __TEMPLATES__ ? new WorkbookModel('trial', 'sheet', rows, undefined, () => { }) : undefined;
	const sheet = book?.sheet ?? createWorksheet(rows);
	const calc = book?.calculation ?? SheetCalculation.forSheet(sheet);
	const clipboard = __TEMPLATES__ && (__TSV__ || !__PREVIOUS__) ? new SheetPaste() : undefined;
	const seen = new Uint32Array(count);
	const samples = [];
	let revision = 0;
	let ready, sent, received, reply, resolve, reject, requestBytes, compiled;
	const start = now();
	const worker = new Worker((engine === 'before' ? '/before/worker.js' : '/' + engine + '.js') + '?trial=' + round, { type: 'module' });
	const post = worker.postMessage.bind(worker);
	worker.postMessage = (...args) => {
		const message = args[0];
		const packet = message instanceof ArrayBuffer ? message : message.packet ?? message.args?.[0];
		if (engine !== 'js' && packet instanceof ArrayBuffer) {
			requestBytes = packet.byteLength;
			if (!args[1]?.includes(packet)) throw new Error('Input packet was cloned');
		}
		post(...args);
		if (message.method === '$start') compiled = message.args[0] instanceof WebAssembly.Module;
		else if (message.kind === 'start') compiled = message.module instanceof WebAssembly.Module;
		else sent = now();
	};
	let collect;
	worker.addEventListener('message', event => {
		const data = event.data;
		if (data?.ready || data?.times) {
			event.stopImmediatePropagation();
			if (data.ready) ready = data.ready;
			else collect(data);
			return;
		}
		if (data instanceof ArrayBuffer || data?.kind === 'result' && data.result !== undefined) {
			received = now();
			reply = data instanceof ArrayBuffer ? data : data.result;
		}
	});
	const service = new WebWorkerService();
	const port = engine === 'js' ? service.createWorkerClient(worker)
		: __RPC_WORKER__ ? new PackedSheetPort(service.createWorkerClient(worker))
			: PackedSheetPort.start(service.createWorkerPort(worker));
	const owner = new SheetWorkerClient(calc, sheet, port, () => resolve(), () => reject(new Error('Worker failure')));

	async function finish() {
		if (transport) {
			const { times, begins, steps } = await new Promise((done, fail) => { collect = done; reject = fail; post('collectTimings'); });
			if (times.length !== revision) throw new Error('Unexpected worker transaction count');
			for (const sample of samples) {
				sample.worker = times[sample.revision - 1];
				if (rewrite) {
					sample.begin = begins[sample.revision - 1];
					sample.step = steps[sample.revision - 1];
					sample.evaluate = sample.worker - sample.begin;
				}
				sample.transit = sample.total - sample.main - sample.worker;
			}
		}
		return samples;
	}

	function check(changes, action) {
		if (!(reply instanceof ArrayBuffer)) throw new Error('Expected transferable numeric reply');
		const pairs = [0, 0];
		const dimensions = readSheetDelta(reply, (key, value) => pairs.push(key, value));
		pairs[0] = dimensions.height;
		pairs[1] = dimensions.width;
		if (range) return range.check(pairs, calc);
		const filling = action === 'fill';
		const all = filling || action === 'copy' || action === 'paste' || action === 'quoted' || action === 'repeat' || !changes || changes.length >= count || family === 'fanout';
		const expected = filling ? count - 1 : all ? count : changes.length;
		if (pairs[0] !== count || pairs[1] !== 2 || pairs.length !== expected * 2 + 2) {
			throw new Error('Unexpected result dimensions or delta size for ' + engine + ' ' + family + ' ' + action + ' got ' + (pairs.length - 2) / 2 + ' expected ' + expected);
		}
		for (let j = 2; j < pairs.length; j += 2) {
			const { row, column } = cellAddress(pairs[j]);
			if (column !== 1 || row < (filling ? 1 : 0) || row >= count || seen[row] === revision) throw new Error('Invalid output key');
			seen[row] = revision;
			const x = Number(rows[row][0]);
			let want = x * factor;
			if (family === 'atan') want = Math.atan(x / 1e7) * factor;
			if (family === 'convert') want = x * 1000 * factor;
			if (family === 'workingDays') want = x * 5 * factor;
			if (family === 'textJoin') want = x * 10 * factor;
			if (family === 'payment') want = -x * factor * 0.01 / (1 - 1.01 ** -36);
			if (family === 'variablePayment') {
				const rate = 0.01 + x / 1e9;
				want = -1000 * factor * rate / (1 - (1 + rate) ** -36);
			}
			if (family === 'normal') want = Math.exp(-0.5 * (x / 1e7 / factor) ** 2) / (factor * Math.sqrt(2 * Math.PI));
			if (family === 'normalCdf') {
				// Integrate the Taylor series for the standard normal density near zero.
				const z = x / 1e7 / factor;
				let term = z, sum = z;
				for (let i = 1; i <= 16; i++) {
					term *= -z * z / (2 * i);
					sum += term / (2 * i + 1);
				}
				want = 0.5 + sum / Math.sqrt(2 * Math.PI);
			}
			if (family === 'student') {
				const theta = Math.atan((1 + x / 1e6) / Math.sqrt(5));
				want = factor * (0.5 + (theta + 2 / 3 * Math.sin(2 * theta) + Math.sin(4 * theta) / 12) / Math.PI);
			}
			if (family === 'exponential') want = 1 - Math.exp(-factor * x / 1e8);
			if (family === 'effective') want = ((1 + (0.01 + x / 1e9) / 12) ** 12 - 1) * factor;
			if (family === 'cumulative') want = -x * factor * (1.01 ** 12 - 1) / (1.01 ** 36 - 1);
			if (family === 'depreciation') want = x * factor / 36;
			if (family === 'varied' || family === 'mixedVaried') want += row % 97;
			if (family === 'shifted' && factor % 2) want = Number(rows[row + 1]?.[0] ?? '0') * factor;
			if (family === 'mixed' || family === 'mixedVaried') want += Math.round(x / 3 * 100) / 100;
			if (family === 'trig') want = Math.sqrt(x + factor) + Math.sin(x);
			if (family === 'fanout' && row > 0) want = x + Number(rows[0][0]) * factor;
			const actual = pairs[j + 1];
			if (!Number.isFinite(actual) || Math.abs(actual - want) > 1e-12 * Math.max(1, Math.abs(want))) {
				throw new Error(engine + ' B' + (row + 1) + ' got ' + actual + ', expected ' + want);
			}
			if ((transport || j === 2 || j + 2 === pairs.length) && calc.display(row, 1) !== displayScalar(actual, false)) {
				throw new Error([engine, family, count, revision, 'B' + (row + 1), rows[row][1],
					'published', calc.display(row, 1), 'reply', displayScalar(actual, false)].join(' '));
			}
		}
		if (!all && changes.some(({ row }) => seen[row] !== revision)) throw new Error('Missing dirty result');
	}

	async function measure(action, changes, record = true, prepare) {
		revision++;
		reply = undefined;
		requestBytes = undefined;
		const completion = new Promise((yes, no) => { resolve = yes; reject = no; });
		if (__TEMPLATES__) globalThis.verifyMs = 0;
		const before = changes ? now() : start;
		const block = prepare?.();
		const prepared = prepare ? now() - before : 0;
		const checked = __TEMPLATES__ ? globalThis.verifyMs : 0;
		const scanStart = rewrite ? performance.now() : 0;
		if (prepare) book.setCells(0, action === 'fill' || action === 'copy' ? 1 : 0, block);
		else if (changes) calc.invalidate(changes);
		else if (calc.pendingCount !== (range?.queries ?? count)) throw new Error('Unexpected formula count');
		if (!calc.workerSafe) throw new Error('Expected worker-compatible formulas');
		const scan = rewrite ? performance.now() - scanStart : 0;
		owner.schedule();
		await completion;
		const done = now();
		if (owner.busy || calc.hasPendingFormulas || !ready) throw new Error('Worker did not settle');
		if (engine !== 'js' && !requestBytes) throw new Error('Missing request packet');
		check(changes, action);
		if (record) samples.push({
			action, total: done - before, main: (sent - before) + (done - received),
			...(transport && { revision, submit: sent - before, publish: done - received }),
			...(rewrite && { scan, encode: globalThis.encodingMs }),
			...(__TEMPLATES__ && { prepare: prepared, ...(__TSV__ ? { ingest: prepared + scan } : { validate: checked + globalThis.verifyMs }) }),
			...(packing && !__TSV__ && { verify: globalThis.verifyMs, write: globalThis.encodingMs - globalThis.verifyMs }),
			...(transport && !changes && { compiled }),
			...(changes ? {} : { ready: ready - start }), bytes: reply.byteLength, requestBytes,
		});
	}

	const timeout = setTimeout(() => reject(new Error('Worker timed out')), 90_000);
	try {
		await measure('cold');
		if (range) {
			await range.run(measure, smoke, transport);
			return await finish();
		}
		if (__TSV__) {
			const reset = rows.flatMap((_, row) => [{ row, column: 0 }, { row, column: 1 }]);
			const overwrite = async () => {
				factor = 2;
				for (let row = 0; row < count; row++) {
					rows[row][0] = String(300 + row);
					rows[row][1] = formula(row);
				}
				await measure('reset', reset, false);
			};
			const fresh = text => new TextDecoder().decode(new TextEncoder().encode(text));
			for (let pass = smoke ? -1 : -2; pass < (smoke ? 1 : 4); pass++) {
				const record = pass >= 0;
				const value = row => String(1 + (row + pass + 9) % 97);
				for (const action of ['paste', 'repeat', 'quoted']) {
					factor = 4;
					const text = fresh(rows.map((_, row) => value(row) + '\t' +
						(action === 'quoted' ? '"' + formula(row) + '"' : formula(row))).join('\n'));
					await measure(action, [], record, () => clipboard.read(text));
					for (let row = 0; row < count; row++) {
						if (rows[row][0] !== value(row) || rows[row][1] !== formula(row)) throw new Error('Incorrect TSV contents');
					}
					await overwrite();
				}
			}
			return await finish();
		}
		if (__TEMPLATES__) {
			// The first cell is already the seed when the fill command runs.
			// Settle its edit separately so the measured delta omits exactly B1.
			const range = { top: 0, left: 1, bottom: count - 1, right: 1 };
			const active = { row: 0, column: 1 };
			let generated;
			const fill = () => {
				if (!__PREVIOUS__) return generated = SheetBlock.fill(rows, range, active, 'down');
				// Previous SheetEditorWidget.fill path, before the model write.
				const values = [];
				for (let row = 0; row < count; row++) values.push([translateFormula(rows[0][1], row, 0)]);
				return values;
			};
			const reset = rows.flatMap((_, row) => [{ row, column: 0 }, { row, column: 1 }]);
			for (let pass = smoke ? -1 : -2; pass < (smoke ? 1 : 4); pass++) {
				const record = pass >= 0;
				factor = 3;
				rows[0][1] = formula(0);
				await measure('seed', [active], false);
				await measure('fill', [], record, fill);
				for (let row = 0; row < count; row++) if (rows[row][1] !== formula(row)) throw new Error('Incorrect fill');
				// Copy the exact filled column, then overwrite it before pasting.
				const copied = rows.map(row => row[1]).join('\n');
				clipboard?.filled(generated, book.version.get(), range);
				clipboard?.copied(copied, book.version.get(), range);
				factor = 2;
				for (let row = 0; row < count; row++) rows[row][1] = formula(row);
				await measure('reset', rows.map((_, row) => ({ row, column: 1 })), false);
				factor = 3;
				const rereadColumn = new TextDecoder().decode(new TextEncoder().encode(copied));
				await measure('copy', [], record, () => __PREVIOUS__ ? parseTableText(rereadColumn, '\t') : clipboard.read(rereadColumn));
				if (rows.map(row => row[1]).join('\n') !== copied) throw new Error('Incorrect internal copy');
				factor = 4;
				const text = rows.map((_, row) => (1 + (row + pass + 9) % 97) + '\t' + formula(row)).join('\n');
				const paste = (input = text) => __PREVIOUS__ ? parseTableText(input, '\t') : clipboard.read(input);
				await measure('paste', [], record, paste);
				if (rows.map(row => row.join('\t')).join('\n') !== text) throw new Error('Incorrect paste');
				// Replace both columns to ensure the exact repeat is a real edit.
				factor = 2;
				for (let row = 0; row < count; row++) {
					rows[row][0] = String(300 + row);
					rows[row][1] = formula(row);
				}
				await measure('reset', reset, false);
				factor = 4;
				// Simulate a fresh read of equal clipboard contents outside the timer.
				const reread = new TextDecoder().decode(new TextEncoder().encode(text));
				await measure('repeat', [], record, () => paste(reread));
				if (rows.map(row => row.join('\t')).join('\n') !== text) throw new Error('Incorrect repeat');
			}
			return await finish();
		}
		const batches = rewrite
			? [['inputs', count, 2, 4], ['rewrite', count, 2, 4], ['one', 1, 8, 32]]
			: family === 'fanout'
				? [['fanout', 1, 2, 5]]
				: [['one', 1, 8, 48], ['hundred', 100, 5, 20], ['inputs', count, 2, 4], ['rewrite', count, 2, 4]];
		for (const [action, size, warm, repeats] of batches) {
			const warmups = smoke ? 1 : warm;
			for (let pass = -warmups; pass < (smoke ? 1 : repeats); pass++) {
				const changes = [];
				if (action === 'rewrite') factor++;
				for (let j = 0; j < size; j++) {
					const row = size === count || action === 'fanout' ? j : (revision * 13 + j * 997) % count;
					rows[row][0] = String((revision + 1) * count + row + 1);
					changes.push({ row, column: 0 });
					if (action === 'rewrite') {
						rows[row][1] = formula(row);
						changes.push({ row, column: 1 });
					}
				}
				await measure(action, changes, pass >= 0);
			}
		}
		return await finish();
	} finally {
		clearTimeout(timeout);
		owner.dispose();
	}
};

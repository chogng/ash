import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { WebWorkerClient } from '../../../../../base/common/worker/webWorker.js';
import { SheetCalculationWorker, testSheetDelta } from './sheetJsWorker.js';
import { PackedSheetPort, SheetResults, SheetWorkerClient, SheetWorkerStartup } from '../../browser/sheetWorkerClient.js';
import { cellKey, parseSheetRange } from '../../common/sheetCells.js';
import { SheetCalculation } from '../../common/sheetFormula.js';
import { readSheetDelta, sheetMagic, type SheetMetadata, type SheetUpdate } from '../../common/sheetPacket.js';
import { createWorksheet } from '../../common/worksheet.js';

test('Prewarming starts one empty worker, transfers ownership once and disposes an unused spare', () => {
	let started = 0, closed = 0;
	using retained = new Emitter<void>();
	const startup = new SheetWorkerStartup({
		_serviceBrand: undefined, getWorkerUrl: () => '',
		createWorkerPort() { throw new Error('Unexpected raw port'); },
		createWorkerClient<T extends object>() {
			started++;
			return new WebWorkerClient<T>({
				onMessage: Event.None, onFailure: Event.None, send: () => assert.fail('Unexpected worksheet data'),
				dispose() { closed++; }, [Symbol.dispose]() { this.dispose(); },
			});
		},
	}, { _serviceBrand: undefined, onDidRetainWindow: retained.event });
	startup.prepare();
	startup.prepare();
	const client = startup.take();
	assert.equal(started, 1);
	startup.prepare();
	retained.fire();
	assert.deepEqual([started, closed], [2, 1]);
	startup.prepare();
	startup.dispose();
	assert.deepEqual([started, closed], [3, 2]);
	client.ensureAvailable();
	client.dispose();
	assert.equal(closed, 3);
});

function deltaValues(buffer: ArrayBuffer) {
	const pairs: unknown[] = [];
	const { height, width } = readSheetDelta(buffer, (key, value) => pairs.push(key, value));
	return [height, width, ...pairs];
}

test('A full input sweep preserves conditional dependencies and only reports changed values', async () => {
	const worker = new SheetCalculationWorker();
	const rows = [['1', '2', '4', '=IF(A1,B1,C1)', '=D1*2', '=42']];
	await worker.$calculate({ kind: 'open', rows, names: undefined, merges: undefined, text: [] });
	const update = await worker.$calculate({ kind: 'block', top: 0, left: 0, columns: 3, values: ['0', '5', '2'] });
	assert.ok(update instanceof ArrayBuffer);
	assert.equal(update.byteLength, 16);
	const delta = await worker.$calculate({ kind: 'edit', height: 1, width: 6, keys: [2], values: ['7'] });
	assert.ok(delta instanceof ArrayBuffer);
	assert.deepEqual(deltaValues(delta), [1, 6, 3, 7, 4, 14]);
});

test('Rewriting the entire sheet drops previous spills and keeps names and unchanged results', async () => {
	const worker = new SheetCalculationWorker();
	const rows = [['2', '=SPLIT("x,y",",")', '', '=A1*2']];
	const names = [{ name: 'Price', range: parseSheetRange('A1')! }];
	await worker.$calculate({ kind: 'open', rows, names, merges: undefined, text: [] });
	const reply = await worker.$calculate({ kind: 'block', top: 0, left: 0, columns: 4, values: ['3', '=Price+1', 'text', '=Price+1'] });
	const changes = new Map<number, unknown>();
	readSheetDelta(reply, (key, value) => changes.set(key, value));
	assert.deepEqual(changes, new Map([[1, 4], [-3, undefined]]));
	const delta = await worker.$calculate({ kind: 'edit', height: 1, width: 4, keys: [0], values: ['6'] });
	assert.ok(delta instanceof ArrayBuffer);
	assert.deepEqual(deltaValues(delta), [1, 4, 1, 7, 3, 7]);
});

test('Complete unordered rectangles omit coordinates, while duplicates and holes use sparse edits', async () => {
	const sheet = createWorksheet(Array.from({ length: 256 }, (_, row) => ['0', '=A' + (row + 1)]));
	const calculation = SheetCalculation.forSheet(sheet);
	assert.equal(calculation.pendingCount, 256);
	using messages = new Emitter<unknown>();
	const requests: SheetUpdate[] = [];
	const transport = new WebWorkerClient<SheetCalculationWorker>({
		...Disposable.None, onFailure: Event.None, onMessage: messages.event,
		send(message) {
			const request = structuredClone(message) as { requestId: number; args: [SheetUpdate]; };
			requests.push(request.args[0]);
			messages.fire({ ...request, kind: 'result', result: testSheetDelta(256, 2, []) });
		},
	});
	using owner = new SheetWorkerClient(calculation, sheet, transport, () => { }, () => assert.fail('Unexpected failure'));
	const run = async () => {
		owner.schedule();
		await Promise.resolve();
		await Promise.resolve();
		assert.equal(owner.busy, false);
	};
	await run();
	const changes = sheet.rows.map((line, row) => {
		line[0] = String(row + 1);
		return { row, column: 0 };
	}).reverse();
	calculation.invalidate(changes);
	await run();
	assert.deepEqual(requests[1], { kind: 'block', top: 0, left: 0, columns: 1, values: sheet.rows.map(line => line[0]) });
	changes[1] = changes[0];
	calculation.invalidate(changes);
	await run();
	const sparse = requests[2];
	assert.equal(sparse.kind, 'edit');
	assert.equal(sparse.keys.length, 255);
	assert.equal(sparse.keys.includes(cellKey(254, 0)), false);

	const all = sheet.rows.flatMap((line, row) => line.map((_, column) => ({ row, column })));
	const units = sheet.rows.flat().reduce((n, raw) => n + raw.length, 0);
	calculation.invalidate(all);
	await run();
	assert.deepEqual(requests[3], { kind: 'columns', rows: sheet.rows, left: 0, columns: 2, units });
	calculation.invalidate([...all].reverse());
	await run();
	assert.deepEqual(requests[4], { kind: 'block', top: 0, left: 0, columns: 2, values: sheet.rows.flat() });
	calculation.invalidate([...all.slice(0, -1), all[0]]);
	await run();
	const duplicate = requests[5];
	assert.equal(duplicate.kind, 'edit');
	assert.equal(duplicate.keys.length, all.length - 1);
	assert.ok(!duplicate.keys.includes(cellKey(255, 1)));

	const formulas = all.filter(at => at.column === 1);
	calculation.invalidate(formulas);
	await run();
	assert.deepEqual(requests[6], {
		kind: 'columns', rows: sheet.rows, left: 1, columns: 1, units: sheet.rows.reduce((n, row) => n + row[1].length, 0),
	});
	calculation.invalidate(formulas);
	sheet.rows[0][0] = '42';
	calculation.invalidate([all[0]]);
	await run();
	const merged = requests[7];
	assert.equal(merged.kind, 'edit');
	assert.equal(merged.keys.length, 257);
	assert.equal(merged.values[merged.keys.indexOf(0)], '42');
});

test('Worker sends just changed numeric results and keeps dependencies even when a result stays equal', async () => {
	const worker = new SheetCalculationWorker();
	const rows = [['1', '3', '3', '=IF(A1,B1,C1)', '=D1*2', '=123']];
	const open = await worker.$calculate({ kind: 'open', rows, text: [], names: undefined, merges: undefined });
	assert.ok(open instanceof ArrayBuffer);
	assert.equal(open.byteLength, 24 + 3 * 8);
	assert.deepEqual(deltaValues(open), [1, 6, 3, 3, 4, 6, 5, 123]);
	const edit = async (column: number, value: string) => {
		const result = await worker.$calculate({ kind: 'edit', keys: [column], values: [value], height: 1, width: 6 });
		assert.ok(result instanceof ArrayBuffer);
		return deltaValues(result);
	};
	assert.deepEqual(await edit(0, '0'), [1, 6]);
	assert.deepEqual(await edit(1, '7'), [1, 6]);
	assert.deepEqual(await edit(2, '8'), [1, 6, 3, 8, 4, 16]);
	assert.deepEqual(await edit(4, '=D1*3'), [1, 6, 4, 24]);
});

test('Worker handles spill removal, blockers, named ranges, errors and grid growth with only cell edits', async () => {
	const worker = new SheetCalculationWorker();
	const sheet = createWorksheet([['a,b', '=SPLIT(A1,",")', '', '=C1&"!"', '=SUM(Sales)', '=E1>0', '=1/E1']]);
	sheet.namedRanges = [{ name: 'Sales', range: parseSheetRange('A2:A8')! }];
	const results = new SheetResults(sheet);
	results.apply(await worker.$calculate({ kind: 'open', rows: structuredClone(sheet.rows), text: [], names: sheet.namedRanges, merges: undefined }));
	const verify = () => {
		const expected = SheetCalculation.forSheet(sheet);
		assert.deepEqual([results.rowCount, results.columnCount], [expected.rowCount, expected.columnCount]);
		for (let row = 0; row < results.rowCount; row++) {
			assert.deepEqual([...(results.spilledColumns(row) ?? [])], [...(expected.spilledColumns(row) ?? [])]);
			for (let column = 0; column < results.columnCount; column++) {
				assert.equal(results.display(row, column), expected.display(row, column));
			}
		}
	};
	verify();
	for (const [row, column, value] of [[0, 2, 'stop'], [0, 2, ''], [0, 0, 'one'], [0, 0, 'x,y'], [0, 1, ''], [1, 0, '4']] as const) {
		if (!sheet.rows[row]) sheet.rows.push(Array(7).fill(''));
		sheet.rows[row][column] = value;
		results.apply(await worker.$calculate({ kind: 'edit', height: sheet.rows.length, width: 7, keys: [cellKey(row, column)], values: [value] }));
		verify();
	}
	assert.equal(results.display(0, 6, true), '25%');
});

test('Worker treats a change in text format as an input edit, including A1', async () => {
	const worker = new SheetCalculationWorker();
	const sheet = createWorksheet([['=3', '=ISFORMULA(A1)', '=SUM(A1)']]);
	const results = new SheetResults(sheet);
	results.apply(await worker.$calculate({ kind: 'open', rows: structuredClone(sheet.rows), text: [], names: undefined, merges: undefined }));
	for (const text of [true, false]) {
		sheet.numberFormats = text ? { A1: { kind: 'text' } } : {};
		results.apply(await worker.$calculate({ kind: 'edit', height: 1, width: 3, keys: [text ? -1 : 0], values: ['=3'] }));
		assert.deepEqual([0, 1, 2].map(column => results.display(0, column)), text ? ['=3', 'FALSE', '0'] : ['3', 'TRUE', '3']);
	}
});

test('Immediate and deferred replies enforce the same numeric run bounds', () => {
	const sheet = createWorksheet([['=1', '=2', '=3']]);
	for (const defer of [true, false]) {
		for (const [first, step] of [[0, 0], [0, 2], [3, 1]]) {
			const packet = new Uint32Array([sheetMagic, 1, 1, 3, first, step, 0, 0, 0, 0, 0, 0]).buffer;
			const results = new SheetResults(sheet);
			assert.throws(() => results.apply(packet, defer), /Invalid numeric sheet run/);
			results.apply(testSheetDelta(1, 3, []));
			assert.equal(results.display(0, 0), '…');
		}
	}
});

test('Coalesced edits keep intermediate deltas private, skip presentation data and ignore disposed replies', async () => {
	const sheet = createWorksheet([['1', '=A1*2', '=10']]);
	sheet.comments = { A1: { messages: [{ id: 'c1249df2-4be1-4a27-b301-ec0f671ea5ce', body: 'private', createdAt: 123 }] } };
	const calculation = SheetCalculation.forSheet(sheet);
	assert.equal(calculation.pendingCount, 2);
	using messages = new Emitter<unknown>();
	const requests: { requestId: number; args: [SheetUpdate]; }[] = [];
	const transport = new WebWorkerClient<SheetCalculationWorker>({
		...Disposable.None, onFailure: Event.None, onMessage: messages.event,
		send: message => requests.push(structuredClone(message) as typeof requests[number]),
	});
	const worker = new SheetCalculationWorker();
	let updates = 0;
	using owner = new SheetWorkerClient(calculation, sheet, transport, () => updates++, () => assert.fail('unexpected fallback'));
	const answer = async (index: number) => {
		const request = requests[index];
		const result = await worker.$calculate(request.args[0]);
		messages.fire({ ...request, kind: 'result', result });
	};
	const edit = (value: string) => {
		sheet.rows[0][0] = value;
		calculation.invalidate([{ row: 0, column: 0 }]);
		owner.schedule();
	};
	owner.schedule();
	await Promise.resolve();
	assert.deepEqual(Object.keys(requests[0].args[0]).sort(), ['kind', 'locale', 'merges', 'names', 'rows', 'text']);
	edit('4');
	edit('7');
	await answer(0);
	assert.equal(updates, 0);
	assert.equal(owner.results.display(0, 1), '…');
	assert.deepEqual(requests[1].args[0], { kind: 'edit', keys: [0], values: ['7'], height: 1, width: 3 });
	await answer(1);
	assert.equal(updates, 1);
	assert.equal(calculation.display(0, 1), '14');
	assert.equal(calculation.display(0, 2), '10');
	assert.equal(calculation.hasPendingFormulas, false);
	edit('9');
	await Promise.resolve();
	owner.dispose();
	await answer(2);
	assert.equal(updates, 1);
	assert.equal(calculation.display(0, 1), '18');
});

test('Packed sheet transport transfers one request, keeps metadata on open and retires pending work', async () => {
	using replies = new Emitter<unknown>();
	const sent: { args: [ArrayBuffer, SheetMetadata?]; }[] = [];
	using port = new PackedSheetPort(new WebWorkerClient({
		...Disposable.None, onMessage: replies.event, onFailure: Event.None,
		send(message, transfer) {
			const request = message as { method: string; args: [ArrayBuffer, SheetMetadata?]; };
			if (request.method === '$start') return;
			assert.equal(request.method, '$calculate');
			const [packet] = request.args;
			assert.strictEqual(transfer?.[0], packet);
			sent.push(structuredClone(request, { transfer: [packet] }));
			assert.equal(packet.byteLength, 0);
		},
	}));
	const names = [{ name: 'Price', range: parseSheetRange('A1')! }];
	const open: SheetUpdate = { kind: 'open', rows: [['2', '=Price']], names, merges: [], locale: 'zh-CN', text: [] };
	const edit: SheetUpdate = { kind: 'edit', height: 1, width: 2, keys: [0], values: ['3'] };
	const opening = port.proxy.$calculate(open);
	assert.deepEqual(sent[0].args[1], { names, merges: [], locale: 'zh-CN' });
	assert.throws(() => port.proxy.$calculate(edit), /Pending/);
	const reply = new Uint32Array([sheetMagic, 2, 1, 2]).buffer;
	replies.fire({ ...sent.at(-1), kind: 'result', result: reply });
	assert.strictEqual(await opening, reply);
	const next = port.proxy.$calculate(edit);
	assert.equal(sent[1].args[1], undefined);
	assert.equal(new DataView(sent[1].args[0]).getUint32(4, true), 3);
	replies.fire({ ...sent.at(-1), kind: 'result', result: reply });
	await next;
	const pending = port.proxy.$calculate(open);
	port.dispose();
	await assert.rejects(pending, /disposed/);
	replies.fire({ ...sent.at(-1), kind: 'result', result: reply });
	assert.equal(sent.length, 3);
});

test('Invalid binary replies fail the sheet once, including failures during prewarming', async () => {
	using replies = new Emitter<unknown>();
	using failures = new Emitter<unknown>();
	using port = new PackedSheetPort(new WebWorkerClient({
		...Disposable.None, onMessage: replies.event, onFailure: failures.event,
		send(message) { replies.fire({ ...message as object, kind: 'result', result: new ArrayBuffer(16) }); },
	}));
	let failed = 0;
	using listener = port.onDidFail(() => failed++);
	const opening = port.proxy.$calculate({ kind: 'open', rows: [['1']], names: [], merges: [], text: [] });
	await assert.rejects(opening, /Invalid sheet/);
	failures.fire(new Error('late failure'));
	assert.equal(failed, 1);
	assert.throws(() => port.ensureAvailable(), /Invalid sheet/);
	using spare = new PackedSheetPort(new WebWorkerClient({ ...Disposable.None, onFailure: failures.event, onMessage: Event.None, send() { } }));
	failures.fire(new Error('startup failed'));
	assert.throws(() => spare.ensureAvailable(), /startup failed/);
});

test('Worker-owned pastes keep volatile edits visible and rebuild local queues on demand', () => {
	const sheet = createWorksheet(Array.from({ length: 256 }, (_, i) => ['2', '=A' + (i + 1), '']));
	const calculation = SheetCalculation.forSheet(sheet);
	assert.equal(calculation.pendingCount, 256);
	let batches = 0;
	const subscription = calculation.onDidChangeInputs(() => batches++);
	const changes = sheet.rows.map((line, row) => {
		line[1] = row === 0 ? '=SPLIT("a,b",",")' : '=A' + (row + 1) + '*4';
		return { row, column: 1 };
	});
	calculation.invalidate(changes);
	assert.ok(calculation.workerSafe);
	sheet.rows[1][1] = '=now()';
	calculation.invalidate([changes[1]]);
	assert.equal(calculation.workerSafe, false);
	calculation.updateFormats({ B2: { kind: 'text' } });
	assert.ok(calculation.workerSafe);
	assert.equal(batches, 3);
	subscription.dispose();
	assert.ok(calculation.hasPendingFormulas);
	assert.equal(calculation.pendingCount, 255);
	assert.equal(calculation.display(0, 2), 'b');
	calculation.calculateBatch(() => false);
	assert.equal(calculation.hasPendingFormulas, false);
	assert.equal(calculation.display(255, 1), '8');
	assert.equal(calculation.display(1, 1), '=now()');
});

test('The opening scan counts formulas without losing local spills, text overrides or later edits', () => {
	const sheet = createWorksheet([['=SPLIT("a,b",",")', '', '=NOW()', '=A2+1'], ['3', '', '', '']]);
	sheet.numberFormats = { C1: { kind: 'text' } };
	const calc = SheetCalculation.forSheet(sheet);
	assert.ok(calc.workerSafe);
	assert.equal(calc.pendingCount, 2);
	assert.equal(calc.display(0, 1), 'b');
	assert.equal(calc.display(0, 2), '=NOW()');
	assert.equal(calc.display(0, 3), '4');
	assert.equal(calc.pendingCount, 0);
	sheet.rows[1][0] = '8';
	calc.invalidate([{ row: 1, column: 0 }]);
	assert.equal(calc.display(0, 3), '9');
	const empty = new SheetCalculation([['1']]);
	assert.equal(empty.pendingCount, 0);
	assert.equal(empty.hasPendingFormulas, false);
});

test('Worker eligibility handles volatile calls, Unicode boundaries and edits before the first local read', () => {
	const rows = [['=ROUND(1.2,1)+ABS(2)']];
	const calc = new SheetCalculation(rows);
	assert.equal(calc.pendingCount, 1);
	for (const raw of ['=rand()', '=RaNdBeTwEeN (1,2)', '=today\t()', '=IF(1,now\u00a0(),0)']) {
		rows[0][0] = raw;
		calc.invalidate([{ row: 0, column: 0 }]);
		assert.equal(calc.workerSafe, false, raw);
	}
	for (const raw of ['=BRAND()', '=RAND1()', '=KNOW()', '=ROW()', '=A1+3', 'TODAY()']) {
		rows[0][0] = raw;
		calc.invalidate([{ row: 0, column: 0 }]);
		assert.equal(calc.workerSafe, true, raw);
	}
	assert.equal(calc.pendingCount, 0);
	assert.equal(calc.hasPendingFormulas, false);
});

import assert from 'node:assert/strict';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { WebWorkerClient } from '../../../../../base/common/worker/webWorker.js';
import { SheetCalculationScheduler } from '../../browser/sheetCalculationScheduler.js';
import { PackedSheetPort } from '../../browser/sheetWorkerClient.js';
import type { SheetCalculationWorker } from './sheetJsWorker.js';
import { SheetCalculation } from '../../common/sheetFormula.js';
import { createWorksheet } from '../../common/worksheet.js';

function idleWindow() {
	let next = 0, now = 0;
	const pending = new Map<number, IdleRequestCallback>();
	const window = {
		performance: { now: () => now },
		requestIdleCallback(callback: IdleRequestCallback) {
			pending.set(++next, callback);
			return next;
		},
		cancelIdleCallback(id: number) { pending.delete(id); },
	} as unknown as Window;
	return {
		window,
		advance(ms: number) { now += ms; },
		get count() { return pending.size; },
		run(remaining: number, didTimeout = false) {
			assert.equal(pending.size, 1);
			const [id, callback] = pending.entries().next().value!;
			pending.delete(id);
			callback({ didTimeout, timeRemaining: () => remaining });
		},
	};
}

test('Idle calculation coalesces edits, yields to input and skips formulas already read by the grid', () => {
	const idle = idleWindow();
	const rows = [['1', '=A1+1'], ['2', '=A2+1'], ['3', '=A3+1']];
	const reads: string[] = [];
	const calc = new SheetCalculation(rows, undefined, (_, value) => { reads.push(value); return value; });
	using scheduler = new SheetCalculationScheduler(idle.window, () => calc);
	scheduler.schedule();
	scheduler.schedule();
	assert.deepEqual(reads, []);
	assert.equal(calc.display(2, 1), '4');
	idle.run(0);
	assert.deepEqual(reads, ['3', '1']);
	assert.equal(idle.count, 1);
	rows[0][0] = '5';
	rows[1][0] = '6';
	calc.invalidate([{ row: 0, column: 0 }, { row: 1, column: 0 }]);
	scheduler.schedule();
	idle.run(10);
	assert.deepEqual(reads, ['3', '1', '6', '5']);
	assert.equal(calc.display(0, 1), '6');
	assert.equal(calc.display(1, 1), '7');
	assert.equal(calc.hasPendingFormulas, false);
	assert.equal(idle.count, 0);
	scheduler.schedule();
	assert.equal(idle.count, 0);
});

test('Timeout work stays bounded by elapsed time and by formula count on coarse clocks', () => {
	const idle = idleWindow();
	let reads = 0;
	const rows = Array.from({ length: 300 }, (_, row) => ['1', '=A' + (row + 1)]);
	const calc = new SheetCalculation(rows, undefined, (_, value) => {
		if (++reads <= 2) idle.advance(2);
		return value;
	});
	using scheduler = new SheetCalculationScheduler(idle.window, () => calc);
	scheduler.schedule();
	idle.run(0, true);
	assert.equal(reads, 2);
	idle.run(30);
	assert.equal(reads, 258);
	idle.run(30);
	assert.equal(reads, 300);
	assert.equal(idle.count, 0);
});

test('Switching sheets retargets queued work and closing the grid cancels the next slice', () => {
	const idle = idleWindow();
	const reads: string[] = [];
	const create = (value: string) => new SheetCalculation([[value, '=A1', '=A1+1']], undefined, (_, v) => {
		reads.push(v);
		return v;
	});
	const first = create('1');
	let current = first;
	using scheduler = new SheetCalculationScheduler(idle.window, () => current);
	scheduler.schedule();
	current = create('2');
	scheduler.schedule();
	idle.run(0);
	assert.deepEqual(reads, ['2']);
	assert.equal(first.hasPendingFormulas, true);
	assert.equal(idle.count, 1);
	scheduler.dispose();
	assert.equal(idle.count, 0);
	assert.equal(current.display(0, 2), '3');
});

test('Unavailable workers fall back once and volatile formulas keep one local value per revision', () => {
	const idle = idleWindow();
	const sheet = createWorksheet(Array.from({ length: 600 }, () => ['=2*3']));
	sheet.rows[0][0] = '=RAND()';
	const calc = SheetCalculation.forSheet(sheet);
	let attempts = 0;
	using scheduler = new SheetCalculationScheduler(idle.window, () => calc, {
		worker: { onWillReleaseWorkers: Event.None, prepare() { }, take() { attempts++; throw new Error('worker unavailable'); } },
		sheet: () => sheet, updated: () => assert.fail('No worker was started'),
	});
	scheduler.schedule();
	assert.equal(attempts, 0);
	const value = calc.display(0, 0);
	assert.equal(calc.display(0, 0), value);
	sheet.rows[0][0] = '=2';
	calc.invalidate([{ row: 0, column: 0 }]);
	scheduler.schedule();
	assert.equal(attempts, 1);
	while (idle.count) idle.run(30);
	assert.equal(calc.hasPendingFormulas, false);
	assert.equal(calc.display(599, 0), '6');
	assert.equal(attempts, 1);
});

test('Small sheets send transferable inputs and recover locally if Wasm initialization fails', async () => {
	const idle = idleWindow();
	const sheet = createWorksheet([['2', '=A1+1']]);
	const calculation = SheetCalculation.forSheet(sheet);
	using replies = new Emitter<unknown>();
	let attempts = 0;
	let transferred = false;
	const fallback = promiseWithResolvers<void>();
	let updated = 0;
	using scheduler = new SheetCalculationScheduler(idle.window, () => calculation, {
		sheet: () => sheet,
		updated() { updated++; fallback.resolve(); },
		worker: {
			onWillReleaseWorkers: Event.None,
			prepare() { },
			take() {
				attempts++;
				return new PackedSheetPort(new WebWorkerClient({
					...Disposable.None, onFailure: Event.None, onMessage: replies.event,
					send(message, transfer) {
						const request = message as { method: string; args: [ArrayBuffer]; };
						if (request.method === '$start') return;
						const [packet] = request.args;
						transferred = packet instanceof ArrayBuffer && transfer?.[0] === packet;
						replies.fire({ ...request, kind: 'failure', error: { name: 'Error', message: 'Wasm initialization failed' } });
					},
				}));
			},
		},
	});
	scheduler.schedule();
	await fallback.promise;
	assert.equal(transferred, true);
	assert.equal(updated, 1);
	assert.equal(scheduler.busy, false);
	idle.run(30);
	assert.equal(scheduler.view.display(0, 1), '3');
	assert.equal(attempts, 1);
});

test('Retaining a sheet releases the worker after publication and sends a full snapshot on the next edit', async () => {
	const sheet = createWorksheet([['2', '=A1+1']]);
	const calculation = SheetCalculation.forSheet(sheet);
	using release = new Emitter<void>();
	using replies = new Emitter<unknown>();
	const clients: WebWorkerClient<SheetCalculationWorker>[] = [];
	const answer: (() => void)[] = [];
	using scheduler = new SheetCalculationScheduler(idleWindow().window, () => calculation, {
		sheet: () => sheet, updated() { },
		worker: {
			onWillReleaseWorkers: release.event,
			prepare() { },
			take() {
				const client = new WebWorkerClient<SheetCalculationWorker>({
					...Disposable.None, onFailure: Event.None, onMessage: replies.event,
					send(message) {
						const [request] = (message as { args: { kind: string; rows: string[][]; }[]; }).args;
						assert.equal(request.kind, 'open');
						const value = Number(request.rows[0][0]) + 1;
						answer.push(() => replies.fire({ ...message as object, kind: 'result', result: new Float64Array([1, 2, 1, value]).buffer }));
					},
				});
				clients.push(client);
				return client;
			},
		},
	});
	scheduler.schedule();
	await Promise.resolve();
	release.fire();
	assert.equal(clients[0].isDisposed, false);
	answer[0]();
	await Promise.resolve();
	assert.equal(clients[0].isDisposed, true);
	assert.equal(scheduler.view.display(0, 1), '3');
	scheduler.schedule();
	assert.equal(clients.length, 1);
	sheet.rows[0][0] = '8';
	calculation.invalidate([{ row: 0, column: 0 }]);
	scheduler.schedule();
	await Promise.resolve();
	answer[1]();
	await Promise.resolve();
	assert.equal(clients[1].isDisposed, false);
	release.fire();
	assert.equal(clients[1].isDisposed, true);
	assert.equal(scheduler.view.display(0, 1), '9');
});

test('Switching large sheets reuses an idle transport, but retires a busy one and ignores its reply', async () => {
	const idle = idleWindow();
	const sheet = createWorksheet(Array.from({ length: 512 }, () => ['=1']));
	let calculation = SheetCalculation.forSheet(sheet);
	using replies = new Emitter<unknown>();
	const clients: WebWorkerClient<SheetCalculationWorker>[] = [];
	const answer: (() => void)[] = [];
	let updates = 0, preparations = 0;
	using scheduler = new SheetCalculationScheduler(idle.window, () => calculation, {
		sheet: () => sheet, updated: () => updates++,
		worker: {
			onWillReleaseWorkers: Event.None,
			prepare() { preparations++; },
			take() {
				const client = new WebWorkerClient<SheetCalculationWorker>({
					...Disposable.None, onFailure: Event.None, onMessage: replies.event,
					send(message) {
						answer.push(() => replies.fire({ ...message as object, kind: 'result', result: new Float64Array([512, 1, 0, 1]).buffer }));
					},
				});
				clients.push(client);
				return client;
			},
		},
	});
	scheduler.prepare();
	scheduler.schedule();
	await Promise.resolve();
	answer[0]();
	await Promise.resolve();
	assert.equal(updates, 1);
	scheduler.prepare();
	assert.equal(preparations, 1);
	calculation = SheetCalculation.forSheet(sheet);
	scheduler.schedule();
	await Promise.resolve();
	assert.equal(clients.length, 1);
	calculation = SheetCalculation.forSheet(sheet);
	scheduler.schedule();
	await Promise.resolve();
	assert.equal(clients[0].isDisposed, true);
	assert.equal(clients.length, 2);
	answer[1]();
	await Promise.resolve();
	assert.equal(updates, 1);
	answer[2]();
	await Promise.resolve();
	assert.equal(updates, 2);
	assert.equal(scheduler.busy, false);
});

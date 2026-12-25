import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overlap, timeline } from './input-scheduling.mjs';
import { bootstrap } from './scheduling-comparison.mjs';

test('clip overlapping nested GC slices at the stage boundary', () => {
	assert.equal(overlap([{ start: -1, end: 3 }, { start: 1, end: 2 }, { start: 4, end: 8 }], 0, 5), 4);
});

test('join a renderer mark without attributing browser work to renderer GC or RAF', () => {
	const events = [
		{ name: 'thread_name', tid: 2, args: { name: 'CrBrowserMain' } },
		...[1, 2, 3].map(id => ({ name: 'stroke-' + id, tid: 1, ts: id * 10000, args: { data: { startTime: id * 10 } } })),
		{ name: 'ThreadControllerImpl::RunTask', tid: 2, ts: 28000, dur: 51000, ph: 'X', args: {} },
		{ name: 'ThreadControllerImpl::RunTask', tid: 1, ts: 28500, dur: 7000, ph: 'X', args: { src_file: 'test/input.cc', src_func: 'Handle' } },
		{ name: 'V8.GC', tid: 1, ts: 28000, dur: 1500, ph: 'X', args: {} },
		{ name: 'RunMicrotasks', tid: 1, ts: 30000, dur: 250, ph: 'X', args: { microtask_count: 2 } },
		{ name: 'Layout', tid: 1, ts: 32500, dur: 1000, ph: 'X', args: {} },
		{ name: 'FireAnimationFrame', tid: 1, ts: 36000, dur: 500, ph: 'X', args: {} },
	];
	const edit = { id: 3, key: 29, version: 4, code: 'x', observed: 1, micro: 1.1, before: 2, model: 3, glyph: 5, submit: 6, frame: 7 };
	const [row] = timeline(events, [edit]);
	assert.equal(row.input.gc, .5);
	assert.equal(row.input.microtasks, .25);
	assert.equal(row.input.longTask, 0);
	assert.equal(row.input.browserTask, 2);
	assert.equal(row.view.layout, 1);
	assert.equal(row.view.raf, 0);
	assert.equal(row.records.find(e => e.source)?.source, 'input.cc:Handle');
	assert.equal(timeline(events.filter(e => e.name !== 'RunMicrotasks'), [edit])[0].input.microtasks, null);
	assert.throws(() => timeline(events, [{ ...edit, version: 5 }]));
	assert.throws(() => timeline(events, [{ ...edit, glyph: 2 }]));
});

test('bootstrap preserves order strata and signed differences', () => {
	const a = [Array(200).fill(1), Array(200).fill(3)];
	const b = [Array(200).fill(0), Array(200).fill(2)];
	const { p50, p99 } = bootstrap(a, b);
	assert.deepEqual(p50, { before: 2, after: 1, delta: -1, delta95: [-1, -1] });
	assert.deepEqual(p99, { before: 3, after: 2, delta: -1, delta95: [-1, -1] });
});

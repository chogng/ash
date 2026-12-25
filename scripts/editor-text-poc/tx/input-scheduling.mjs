// Join keydown timestamps to the renderer trace via the mark in that same capture listener.
// Durations in the report are ms. Categories overlap, including nested V8 GC slices.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

export function overlap(events, from, to) {
	let cursor = from, total = 0;
	for (const { start, end } of events) {
		total += Math.max(0, Math.min(to, end) - Math.max(cursor, start));
		cursor = Math.max(cursor, end);
	}
	return total;
}

export function timeline(events, edits) {
	const marks = events.filter(e => e.name.startsWith('stroke-'));
	assert.equal(marks.length, edits.length + 2);
	const renderer = marks[0].tid;
	const browser = events.find(e => e.name === 'thread_name' && e.args.name === 'CrBrowserMain')?.tid;
	assert(browser && browser !== renderer);
	const hasMicrotasks = events.some(e => e.tid === renderer && e.name === 'RunMicrotasks');
	const markById = new Map(marks.map(e => [Number(e.name.slice(7)), e]));
	assert.equal(markById.size, marks.length);
	// Reject mismatched key/trace files, including a different run with the same stroke IDs.
	const origins = edits.map(edit => edit.key + edit.observed - markById.get(edit.id).args.data.startTime);
	assert(Math.max(...origins) - Math.min(...origins) < 1, 'Inconsistent page time origin');
	const slices = events.filter(e => (e.tid === renderer || e.tid === browser) && e.ph === 'X' && e.dur > 0 &&
		/^(ThreadControllerImpl::RunTask|EventDispatch|RunMicrotasks|.*GC.*|FireAnimationFrame|TimerFire|Layout|UpdateLayoutTree|.*IPC.*|.*Mojo.*)$/.test(e.name))
		.sort((a, b) => a.ts - b.ts);
	let cursor = 0;
	return edits.map((edit, i) => {
		const { id, code, version, observed, micro, before, model, glyph, submit, frame } = edit;
		assert(id === i + 3 && version === id + 1 && code === (i % 2 ? 'Backspace' : 'x'));
		assert([observed, micro, before, model, glyph, submit, frame].every(Number.isFinite));
		assert(0 <= observed && observed <= micro && observed <= before && before <= model && model <= glyph && glyph <= submit && frame >= observed);
		const mark = markById.get(id);
		assert.equal(mark.tid, renderer);
		const zero = mark.ts - observed * 1000;
		const last = Math.max(frame, submit);
		while (cursor < slices.length && slices[cursor].ts + slices[cursor].dur < zero) cursor++;
		const records = [];
		for (let j = cursor; j < slices.length && slices[j].ts <= zero + last * 1000; j++) {
			const e = slices[j];
			const start = (e.ts - zero) / 1000, end = start + e.dur / 1000;
			if (end <= 0) continue;
			const { src_file, src_func, data } = e.args;
			records.push({ thread: e.tid === renderer ? 'renderer' : 'browser', name: e.name, start, end,
				source: src_file && src_file.split('/').pop() + ':' + src_func, type: data?.type,
				cpu: e.tdur === undefined ? undefined : e.tdur / 1000, count: e.args.microtask_count });
		}
		const main = records.filter(e => e.thread === 'renderer');
		const gc = main.filter(e => e.name.includes('GC'));
		const tasks = main.filter(e => e.name === 'ThreadControllerImpl::RunTask');
		const stage = (from, to) => {
			const time = regex => overlap(main.filter(e => regex.test(e.name)), from, to);
			return { duration: to - from, gc: overlap(gc, from, to), raf: time(/^FireAnimationFrame$/),
				layout: time(/^(Layout|UpdateLayoutTree)$/), microtasks: hasMicrotasks ? time(/^RunMicrotasks$/) : null,
				longTask: overlap(tasks.filter(e => e.end - e.start >= 50), from, to),
				browserTask: overlap(records.filter(e => e.thread === 'browser' && e.name === 'ThreadControllerImpl::RunTask'), from, to) };
		};
		return { id, version, code, observed, micro, before, model, glyph, submit, frame,
			phases: edit.phases, reads: edit.reads,
			input: stage(0, before), view: stage(model, glyph), records };
	});
}

if (import.meta.main) {
	const dir = process.argv[2];
	const report = [];
	for (const backend of ['typescript', 'rust']) {
		const base = join(dir, backend + 'long');
		const files = JSON.parse(readFileSync(base + '.json', 'utf8'));
		assert.deepEqual(files.map(f => f.n), [6343, 201040]);
		for (const { n, edits, state, ready } of files) {
			assert(state.rust === (backend === 'rust') && state.accurate && ready.version === edits.at(-1).version && edits.length === 200);
			const events = JSON.parse(gunzipSync(readFileSync(base + '-' + n + '.json.gz')));
			report.push({ backend, n, rows: timeline(events, edits) });
		}
	}
	console.log(JSON.stringify(report, (_, value) => typeof value === 'number' ? +value.toFixed(4) : value));
}

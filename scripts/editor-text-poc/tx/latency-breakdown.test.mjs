import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarizeListeners } from './listener-probe.mjs';
import { analyze, compare, targets } from './latency-breakdown.mjs';

test('Desktop latency report', () => {
	const dir = mkdtempSync(join(tmpdir(), 'ash-latency-'));
	const cleanup = () => rmSync(dir, { recursive: true, force: true });
	const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
	const interrupt = () => { cleanup(); process.exit(1); };
	for (const signal of signals) process.once(signal, interrupt);
	try {
		const save = (name, data) => writeFileSync(join(dir, name + '.json'), JSON.stringify(data));
		const keys = Array.from({ length: 202 }, (_, i) => ({
			key: i * 100, before: .5, publish: 1, first: 1, model: 2, glyph: 3, submit: 3.5,
			onDidChangeContentOrInjectedText: .1, emitContentChangeEvent: 0, version: i + 2,
		}));
		const frames = keys.slice(0, 16).map(k => k.key + 8.5);
		const rows = frames.slice(2).map((_, j) => ({ i: j + 2, frame: j + 2, ms: 8.5, submit: 3.5 }));
		for (const backend of ['typescript', 'rust']) {
			for (const id of ['long', 1, 2, 3]) {
				const count = id === 'long' ? 202 : 16;
				save(backend + id, [6343, 201040].map(n => {
					if (id !== 'long') {
						const prefix = backend + id + '-' + n;
						save(prefix, { keys: keys.slice(0, count), frames, info: { candidates: [{ width: 700, visible: 777 }] } });
						save(prefix + '-pixels', { rows, missing: [] });
					}
					return { n, bytes: n === 6343 ? 150014 : 5406904, open: { lines: n, lang: 'javascript' },
						state: { accurate: true, rust: backend === 'rust', history: count, lineCount: n },
						edits: keys.slice(2, count), ready: { version: count + 1, accurateMs: 15 } };
				}));
			}
		}
		const report = analyze(dir, dir);
		const longOnly = analyze(dir, dir, true);
		assert.deepEqual(longOnly, { runs: report.runs, pixels: [] });
		assert.equal(compare(longOnly, longOnly).length, 8);
		assert.equal(report.runs.length, 8);
		assert.equal(report.pixels.length, 4);
		assert(targets(report).largeFile.every(goal => goal.pass));
		assert(targets(report).backendGap.every(goal => goal.pass));
		const changed = structuredClone(report);
		changed.runs[0].stages.inputToSubmit.p99 += 1;
		assert.equal(compare(report, changed)[0].deltaMs.inputToSubmit.p99, 1);
		changed.pixels[1].stages.inputToMatch.p50 += .00001;
		assert(targets(changed).largeFile.some(goal => goal.pass === false));
		changed.pixels[0].stages.inputToMatch.p50 = 100;
		changed.pixels[2].stages.inputToMatch.p50 = 103;
		assert(targets(changed).backendGap.some(goal => goal.gapPct === 3 && goal.pass === false));

		const prefix = 'rust1-201040-pixels';
		save(prefix, { rows: rows.slice(1), missing: [2] });
		const partial = analyze(dir, dir);
		assert(targets(partial).largeFile.some(goal => goal.pass === null));
		assert.throws(() => compare(report, partial), /Incomplete comparison/);
		save(prefix, { rows: rows.slice(1), missing: [3] });
		assert.throws(() => analyze(dir, dir), /rust1-201040/);
		save(prefix, { rows, missing: [] });
		const files = JSON.parse(readFileSync(join(dir, 'rustlong.json'), 'utf8'));
		files[0].edits[0].version++;
		save('rustlong', files);
		assert.throws(() => analyze(dir, dir), /rustlong/);
	} finally {
		for (const signal of signals) process.off(signal, interrupt);
		cleanup();
	}
});

test('listener summaries distinguish repeated delivery from nested delivery', () => {
	const outer = { id: 1, depth: 1, ms: 5, children: 2 };
	const inner = { id: 2, parent: 1, depth: 2, ms: 1, children: 0 };
	const [first, second] = summarizeListeners({
		edits: [{ calls: [outer, inner, inner] }, { calls: [outer, inner, inner] }],
		sources: { 1: 'outer', 2: 'inner' },
	});
	assert.deepEqual(first, { id: 1, source: 'outer', count: 2, repeated: 0, inclusiveMs: 10, selfMs: 6, maxDepth: 1, parents: { root: 2 } });
	assert.deepEqual(second, { id: 2, source: 'inner', count: 4, repeated: 2, inclusiveMs: 4, selfMs: 4, maxDepth: 2, parents: { 1: 4 } });
});

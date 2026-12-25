// Desktop probe v1. Keep the two long runs separate from each other and from screencasts.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const backends = ['typescript', 'rust'];
const sizes = [6343, 201040];
const limits = { inputToSubmit: 3.5, submitToMatch: 5, inputToMatch: 8.5 };
const read = (dir, name) => JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));

function summarize(samples) {
	assert(samples.length, 'No samples');
	return Object.fromEntries(Object.keys(samples[0]).map(field => {
		const values = samples.map(sample => sample[field]).sort((a, b) => a - b);
		assert(values.every(value => Number.isFinite(value) && value >= 0), field);
		const n = values.length;
		const median = (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2;
		const percentile = p => values[Math.ceil(n * p) - 1];
		return [field, { p50: median, p95: percentile(.95), p99: percentile(.99) }];
	}));
}

function filesFor(dir, label, backend, count) {
	const files = read(dir, label);
	assert.deepEqual(files.map(file => file.n), sizes, label);
	for (const { n, bytes, open, edits, state } of files) {
		assert.equal(bytes, n === 6343 ? 150014 : 5406904, label);
		assert.equal(state.rust, backend === 'rust', label);
		assert(state.accurate && open.lines === n && open.lang === 'javascript', label);
		assert.equal(edits.length, count, label);
		if (state.rust) assert(state.history === count + 2 && state.lineCount === n, label);
		for (const [i, edit] of edits.entries()) {
			assert.equal(edit.version, i + 4, label);
			assert(Number.isFinite(edit.key) && (!i || edit.key > edits[i - 1].key), label);
		}
	}
	return files;
}

function longRun(run, backend, { n, edits, ready }) {
	if (run === 'reverse') {
		assert.equal(ready.version, edits.at(-1).version);
		assert(Number.isFinite(ready.accurateMs) && ready.accurateMs >= 0);
	}
	const samples = edits.map(({ before, publish, first, model, glyph, submit,
		onDidChangeContentOrInjectedText, emitContentChangeEvent }) => {
		assert([before, publish, first, model, glyph, submit].every(Number.isFinite));
		return {
			inputToBeforeInput: before, beforeInputToPublish: publish - before,
			publishToViewEventEnd: model - publish, viewEventEndToGlyph: glyph - model,
			glyphToSubmit: submit - glyph, inputToSubmit: submit,
			publishToFirstViewHandler: first - publish, firstViewHandlerToEventEnd: model - first,
			onDidChangeContentOrInjectedText, emitContentChangeEvent,
		};
	});
	return { run, backend, n, count: samples.length, lastKeyToFirstLineAccurate: ready?.accurateMs,
		stages: summarize(samples) };
}

function pixelRun(raw, backend, n, rounds) {
	const samples = [], missing = [];
	for (const [id, files] of rounds) {
		const prefix = backend + id + '-' + n;
		const { keys, frames, info } = read(raw, prefix);
		const result = read(raw, prefix + '-pixels');
		const edits = files?.find(file => file.n === n).edits;
		assert(info.candidates[0].width === 700 && info.candidates[0].visible === 777, prefix);
		assert.equal(keys.length, 16, prefix);
		for (const [i, key] of keys.entries()) {
			assert(Number.isFinite(key.key) && (!i || key.key > keys[i - 1].key), prefix);
			if (edits && i >= 2) {
				assert.equal(key.key, edits[i - 2].key, prefix);
				assert.equal(key.submit, edits[i - 2].submit, prefix);
			}
		}
		assert.deepEqual([...result.rows.map(row => row.i), ...result.missing].sort((a, b) => a - b),
			Array.from({ length: 14 }, (_, i) => i + 2), prefix);
		for (const i of result.missing) missing.push({ id, i });
		for (const { i, frame, ms, submit } of result.rows) {
			assert.equal(keys[i].submit, submit, prefix);
			assert(Number.isInteger(frame) && Number.isFinite(frames[frame]), prefix);
			assert.equal(frames[frame] - keys[i].key, ms, prefix);
			assert(!keys[i + 1] || frames[frame] < keys[i + 1].key, prefix);
			samples.push({ inputToSubmit: submit, submitToMatch: ms - submit, inputToMatch: ms });
		}
	}
	return { backend, n, count: samples.length, missing, stages: summarize(samples) };
}

export function analyze(raw, reverse, longOnly = false) {
	const runs = [], pixels = [];
	for (const [run, dir] of [['original', raw], ['reverse', reverse]]) {
		for (const backend of backends) {
			for (const file of filesFor(dir, backend + 'long', backend, 200)) runs.push(longRun(run, backend, file));
		}
	}
	if (longOnly) return { runs, pixels };
	const hasVS = readdirSync(raw).some(name => /^vs\d+-\d+/.test(name));
	for (const backend of hasVS ? ['vs', ...backends] : backends) {
		const rounds = backend === 'vs' ? [[2], [3], [4]] :
			[1, 2, 3].map(id => [id, filesFor(raw, backend + id, backend, 14)]);
		for (const n of sizes) pixels.push(pixelRun(raw, backend, n, rounds));
	}
	return { runs, pixels };
}

function ashRows({ runs, pixels }) {
	return [...runs, ...pixels.filter(row => row.backend !== 'vs')];
}

export function targets(report) {
	const largeFile = [], backendGap = [];
	for (const row of ashRows(report)) {
		const { run = 'pixels', n, backend, stages } = row;
		const complete = !row.missing?.length;
		if (n === 201040) {
			for (const [metric, limit] of Object.entries(limits)) {
				if (!stages[metric]) continue;
				const value = stages[metric].p50;
				largeFile.push({ run, backend, metric, value, limit, pass: complete ? value <= limit : null });
			}
		}
		if (backend !== 'typescript') continue;
		const rust = ashRows(report).find(other => other.backend === 'rust' && other.n === n && other.run === row.run);
		for (const metric of Object.keys(limits)) {
			if (!stages[metric]) continue;
			const ts = stages[metric].p50;
			const gapPct = ts > 0 ? Math.abs(rust.stages[metric].p50 - ts) / ts * 100 : null;
			backendGap.push({ run, n, metric, gapPct, pass: complete && !rust.missing?.length && gapPct !== null ? gapPct < 3 : null });
		}
	}
	return { largeFile, backendGap };
}

export function compare(before, after) {
	const baseline = ashRows(before);
	return ashRows(after).map(row => {
		const { run, backend, n, stages } = row;
		const old = baseline.find(other => other.run === run && other.backend === backend && other.n === n);
		assert(old && old.count === row.count && !old.missing?.length && !row.missing?.length,
			'Incomplete comparison: ' + [run ?? 'pixels', backend, n].join('/'));
		const deltaMs = {};
		for (const [field, values] of Object.entries(stages)) {
			deltaMs[field] = Object.fromEntries(Object.entries(values).map(([p, value]) => [p, value - old.stages[field][p]]));
		}
		return { run: run ?? 'pixels', backend, n, deltaMs };
	});
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const longOnly = args[0] === '--long-only';
	if (longOnly) args.shift();
	assert(args.length === 2 || (args.length === 5 && args[2] === '--baseline'),
		'Usage: node latency-breakdown.mjs [--long-only] <raw> <reverse> [--baseline <old-raw> <old-reverse>]');
	const report = analyze(args[0], args[1], longOnly);
	const comparison = args.length === 5 ? compare(analyze(args[3], args[4], longOnly), report) : undefined;
	// Decide thresholds and compute deltas before rounding for display.
	console.log(JSON.stringify({ schemaVersion: 1, ...report, targets: targets(report), comparison },
		(_, value) => typeof value === 'number' ? Number(value.toFixed(4)) : value, 2));
}

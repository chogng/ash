// Both orders must use the same workload. Preserve adjacent insert/delete pairs when resampling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze, compare } from './latency-breakdown.mjs';

const orders = ['original', 'reverse'];
const stages = {
	inputToBeforeInput: e => e.before,
	publishToViewEventEnd: e => e.model - e.publish,
	viewEventEndToGlyph: e => e.glyph - e.model,
	inputToSubmit: e => e.submit,
};
const blockSize = 10;
const iterations = 2000;

function distribution(values) {
	values.sort((a, b) => a - b);
	const n = values.length;
	return [(values[n / 2 - 1] + values[n / 2]) / 2, values[Math.ceil(n * .95) - 1], values[Math.ceil(n * .99) - 1]];
}

export function bootstrap(before, after) {
	let seed = 20261224;
	const sample = rounds => {
		const result = [];
		for (const values of rounds) {
			assert(values.length === 200);
			for (let i = 0; i < values.length; i += blockSize) {
				seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
				const index = Math.floor(seed / 2 ** 32 * (values.length / blockSize)) * blockSize;
				for (let j = 0; j < blockSize; j++) result.push(values[index + j]);
			}
		}
		return distribution(result);
	};
	const deltas = [[], [], []];
	for (let i = 0; i < iterations; i++) {
		const a = sample(before), b = sample(after);
		deltas.forEach((values, p) => values.push(b[p] - a[p]));
	}
	const a = distribution(before.flat()), b = distribution(after.flat());
	return Object.fromEntries(deltas.map((values, p) => {
		values.sort((x, y) => x - y);
		return [['p50', 'p95', 'p99'][p], {
			before: a[p], after: b[p], delta: b[p] - a[p],
			delta95: [values[Math.ceil(.025 * iterations) - 1], values[Math.ceil(.975 * iterations) - 1]],
		}];
	}));
}

if (import.meta.main) {
	const dirs = process.argv.slice(2);
	assert(dirs.length === 2, 'Usage: node scheduling-comparison.mjs <before> <after>');
	const [before, after] = dirs.map(dir => analyze(join(dir, orders[0]), join(dir, orders[1]), true));
	const comparison = compare(before, after);
	const pooled = [];
	for (const backend of ['typescript', 'rust']) {
		const groups = dirs.map(dir => orders.map(order => JSON.parse(readFileSync(join(dir, order, backend + 'long.json'), 'utf8'))));
		for (const n of [6343, 201040]) {
			const metrics = {};
			for (const [key, duration] of Object.entries(stages)) {
				const [a, b] = groups.map(group => group.map(files => files.find(file => file.n === n).edits.map(duration)));
				metrics[key] = bootstrap(a, b);
			}
			pooled.push({ backend, n, metrics });
		}
	}
	console.log(JSON.stringify({ iterations, blockSize, pooled, comparison }, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v, 2));
}

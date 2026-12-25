// Join the Desktop probe and pixel matcher by stroke, before computing quantiles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , directory, ...rounds] = process.argv;
assert(directory && rounds.length && new Set(rounds).size === rounds.length,
	'Usage: node frame-phases.mjs <report directory> <round> [round ...]');
const read = name => JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'));
const results = [];

for (const round of rounds) {
	assert(/^\d+$/.test(round));
	for (const backend of ['typescript', 'rust']) {
		const label = backend + round;
		const files = read(label);
		assert.deepEqual(files.map(file => file.n), [6343, 201040]);
		for (const { n, state, edits, open } of files) {
			assert.equal(state.rust, backend === 'rust');
			assert(state.accurate && open.lines === n && open.lang === 'javascript');
			const prefix = label + '-' + n;
			const { keys, frames } = read(prefix);
			const pixels = read(prefix + '-pixels');
			assert.equal(edits.length, 14);
			if (state.rust) assert(state.history === keys.length && state.lineCount === n);
			assert.equal(keys.length, edits.length + 2);
			assert(keys.every(key => (key.done === undefined) === (keys[0].done === undefined)));
			assert.equal(pixels.rows.length, edits.length);
			assert.deepEqual(pixels.missing, []);
			const samples = pixels.rows.map(({ i, frame, ms, submit }, index) => {
				assert.equal(i, index + 2);
				const key = keys[i];
				const { tx, view, done } = key;
				assert.equal(key.key, edits[index].key);
				assert.equal(key.submit, submit);
				assert.equal(key.tx, edits[index].tx);
				assert.equal(key.view, edits[index].view);
				assert(Number.isInteger(edits[index].version));
				if (index) assert.equal(edits[index].version, edits[index - 1].version + 1);
				assert.equal(frames[frame] - key.key, ms);
				assert(!keys[i + 1] || frames[frame] < keys[i + 1].key);
				assert(0 <= tx && tx <= key.glyph && key.glyph <= view && view <= submit && submit <= ms,
					JSON.stringify({ prefix, i, key, ms }));
				return {
					inputToTransaction: tx, transactionToView: view - tx,
					viewToSubmit: submit - view, submitToMatch: ms - submit, inputToMatch: ms,
					...(done === undefined ? {} : {
						submitToCallback: done - submit,
						transactionToGpuUpdate: key.layout - tx,
						gpuUpdateToView: view - key.layout,
					}),
				};
			});
			const { read: start, readEnd, modelStart, bufferStart, bufferEnd, modelEnd, mount } = open;
			assert(0 <= start && start <= readEnd && readEnd <= modelStart && modelStart <= bufferStart
				&& bufferStart <= bufferEnd && bufferEnd <= modelEnd && modelEnd <= mount);
			const quantiles = {};
			for (const field of Object.keys(samples[0])) {
				const values = samples.map(sample => sample[field]).sort((a, b) => a - b);
				assert(values.every(value => Number.isFinite(value) && value >= 0));
				const middle = Math.floor(values.length / 2);
				const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
				quantiles[field] = [median, values[Math.ceil(0.95 * values.length) - 1]];
			}
			results.push({ label, n, opening: {
				beforeRead: start, readRequest: readEnd - start, beforeModel: modelStart - readEnd,
				buffer: bufferEnd - bufferStart, otherModel: modelEnd - modelStart - (bufferEnd - bufferStart),
				registrationAndAttach: mount - modelEnd, mount, firstMatch: pixels.open,
				...(open.layout === undefined ? {} : {
					mountToGpuUpdate: open.layout - mount, gpuUpdateToSubmit: open.submit - open.layout,
				}),
			}, quantiles, samples });
		}
	}
}
console.log(JSON.stringify(results, null, 2));

// Run separately from timings. This checks correctness and Wasm high-water
// marks, not process RSS or proof of the absence of leaks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { initSync, Store } from '../../../.build/text/web/ash_text.js';
const { memory } = initSync({ module: readFileSync('../../../.build/text/web/ash_text_bg.wasm') });
const result = await build({
	entryPoints: ['../../../src/ash/editor/common/model/textModel.ts'],
	bundle: true,
	format: 'esm',
	platform: 'node',
	tsconfig: '../../../tsconfig.base.json',
	write: false,
});
const { TextModel } = await import(
	'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
);
const body = '中文😀sample\n'.repeat(400);
const sizes = [];
const long = process.argv.includes('--long');
const batches = long ? 20000 : 1000;
const heaps = [];
let undos = 0, redos = 0;
for (let pass = 0; pass < 6; pass++) {
	const store = new Store();
	const options = { historyLimit: { transactions: 100, textUnits: 100000 } };
	const ts = new TextModel(body, options);
	const rust = new TextModel(body, { ...options, textKernel: () => store });
	const docs = [ts, rust];
	const snapshots = [];
	let step = 0;
	function check() {
		assert.equal(rust.getText(), ts.getText());
		assert.equal(rust.getVersionId(), ts.getVersionId());
		assert.equal(rust.getAlternativeVersionId(), ts.getAlternativeVersionId());
		assert.equal(rust.canUndo(), ts.canUndo());
		assert.equal(rust.canRedo(), ts.canRedo());
		assert.equal(rust.getLineId(step % rust.getLineCount()), ts.getLineId(step % ts.getLineCount()));
		assert.ok(store.history_len(false) + store.history_len(true) <= 100);
	}
	try {
		for (; step < batches; step++) {
			const ops = Array.from({ length: long && step % 5 ? 1 : 8 }, (_, i) => {
				const line = ((i * 47 + step * 17) % 390) + 1;
				const start = Math.min(3, ts.getLineMaxColumn(line));
				return {
					range: {
						startLineNumber: line,
						startColumn: start,
						endLineNumber: line,
						endColumn: Math.min(start + 1, ts.getLineMaxColumn(line)),
					},
					text: ['\n', '😀', 'A', '汉', '', String(step)][(i + step) % 6],
				};
			});
			assert.deepEqual(rust.applyOperations(ops), ts.applyOperations(ops));
			if (step % (long ? 1000 : 80) === 0) snapshots.push([rust.createVersionedSnapshot(), ts.getText()]);
			if (step % 91 === 0) rust.getTextBuffer().maintain();
			if (step % 100 === 99) {
				for (let i = 0; i < 90; i++) {
					const expected = ts.undo();
					assert.deepEqual(rust.undo(), expected);
					if (expected) undos++;
				}
				for (let i = 0; i < 70; i++) {
					const expected = ts.redo();
					assert.deepEqual(rust.redo(), expected);
					if (expected) redos++;
				}
			}
			if (step % 31 === 0) check();
		}
		check();
	} finally {
		for (const d of docs) d.dispose();
	}
	for (const [snap, text] of snapshots) assert.equal(snap.getText(), text);
	sizes.push(memory.buffer.byteLength);
	if (global.gc) {
		global.gc();
		heaps.push(process.memoryUsage().heapUsed);
	}
}
console.log(JSON.stringify({ passes: sizes.length, batches: sizes.length * batches, undos, redos, heaps, wasmCapacityBytes: sizes }));

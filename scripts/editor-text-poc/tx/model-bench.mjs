import assert from 'node:assert/strict';
import { reference } from './tx-verify.mjs';

const now = () => performance.now() * 1000;
const row = '中文编辑器🚀01234567\n';
export function workload(size, width, scattered = false) {
	const lines = size === 'large' ? 524288 : 8192;
	const text = row.repeat(lines);
	const count = width === 1 ? 800 : width === 16 ? 128 : 32;
	const batches = [];
	let pos = text.length / 2;
	for (let i = 0; i < count; i++) {
		if (width === 1 && !scattered) {
			const insert = i % 8 === 7 ? '汉🚀\n' : '汉🚀';
			batches.push([{ a: pos, b: pos, text: insert }]);
			pos += insert.length;
		} else {
			const edits = Array.from({ length: width }, (_, j) => {
				const a = (((i * width + j) * 7919) % lines) * row.length;
				return { a, b: a + 4, text: '改🚀\n' };
			});
			batches.push(edits.sort((x, y) => x.a - y.a));
		}
	}
	const expected =
		width === 1 && !scattered
			? text.slice(0, text.length / 2) + batches.map((b) => b[0].text).join('') + text.slice(text.length / 2)
			: reference(
					text,
					batches.flat().sort((x, y) => x.a - y.a),
				);
	assert.equal(text.charAt(0), '中');
	assert.equal(expected.charAt(0), width === 1 && !scattered ? '中' : '改');
	return { text, expected, batches, lines, width, count, scattered };
}
export function rowSample(d, w, capture) {
	const { text, expected, batches, count, width, lines } = w;
	let checksum = 0,
		last,
		kept;
	const start = now();
	d.open(text);
	const opened = now();
	for (let i = 0; i < count; i++) {
		last = d.apply(batches[i], capture);
		checksum += last.changes.length;
		if (capture) {
			if (i === count - 1) kept = last.snapshot;
			else last.snapshot.free();
		}
	}
	const commit = now();
	assert.equal(last.versionId, count + 1);
	assert.equal(last.lines, lines + 1 + (width === 1 && !w.scattered ? count / 8 : count * width));
	assert.equal(checksum, count * width);
	assert.ok(d.read() === expected);
	const snapStart = now();
	for (let i = 0; i < 32; i++) d.snapshot().free();
	const snapEnd = now();
	if (!kept) kept = d.snapshot();
	const undoStart = now();
	for (let i = 0; i < count; i++) {
		last = d.undo();
		checksum += last.changes.length;
	}
	const undone = now();
	assert.equal(last.versionId, 2 * count + 1);
	assert.equal(last.alternative, 1);
	assert.ok(d.read() === text);
	const readStart = now();
	const value = kept.read();
	const unit = value.charCodeAt(text.length / 2);
	const readEnd = now();
	assert.ok(value === expected && unit === expected.charCodeAt(text.length / 2));
	kept.free();
	const redoStart = now();
	for (let i = 0; i < count; i++) {
		last = d.redo();
		checksum += last.changes.length;
	}
	const redone = now();
	assert.equal(last.versionId, 3 * count + 1);
	assert.equal(last.alternative, count + 1);
	assert.equal(checksum, 3 * count * width);
	assert.ok(d.read() === expected);
	d.close();
	return [
		opened - start,
		(commit - opened) / count,
		(undone - undoStart) / count,
		(redone - redoStart) / count,
		(snapEnd - snapStart) / 32,
		readEnd - readStart,
	];
}

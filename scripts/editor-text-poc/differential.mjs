import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const names = ['ash', 'rust'];
const constructors = names.map((v) => require(process.env.POC + '/' + v + '.cjs').TextModel);
const open = (text, options) => constructors.map((Model) => new Model(text, options));
const plain = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
let step = 0;
function same(results) {
	for (let i = 1; i < results.length; i++) assert.deepEqual(results[i], results[0], names[i] + ' at step ' + step);
}
function state(m, full) {
	const n = m.getLineCount();
	const indices = full ? Array.from({ length: n }, (_, i) => i) : [0, step % n, n - 1];
	const ids = indices.map((i) => m.getLineId(i));
	assert.deepEqual(
		ids.map((id) => m.getLineIndex(id)),
		indices,
	);
	return [
		m.getValue(undefined, true),
		m.getVersionId(),
		m.getAlternativeVersionId(),
		m.getEOL(),
		m.canUndo(),
		m.canRedo(),
		ids,
		indices.map((i) => m.getLineContent(i + 1)),
		plain(m.getPositionAt(step % (m.getValueLength() + 1))),
	];
}
function edit(m, list) {
	return m.applyOperations(list.map(([a, b, text]) => ({ range: m.getRangeAt(a, b - a), text })));
}
function replay(eol, initialSeed) {
	let seed = initialSeed;
	const random = (n) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
	const docs = open('\uFEFF' + ('字😀a' + eol).repeat(65), {
		historyLimit: { transactions: 64, textUnits: 4096 },
	});
	const events = docs.map((m) => {
		const rows = [];
		m.onDidChangeContent((e) => rows.push(plain(e)));
		return rows;
	});
	const snapshots = [];
	for (let t = 0; t < 5000; t++, step++) {
		const d = docs[0],
			n = d.getValueLength();
		const action = random(20);
		const inserts = ['a', '😀', '\r\n', '\n一\n', '', '🧑‍💻', '\ud801', '\udfff', '\0', 'שלום', '\r', '\u2028'];
		const at = random(n + 1);
		const list = [[at, Math.min(n, at + random(6)), inserts[random(inserts.length)]]];
		if (action === 3 && at >= 8) list.push([0, 1, '𠮷\n']);
		const apply = (m) => {
			if (action <= 1) return m.undo();
			if (action === 2) return m.redo();
			if (action === 4) {
				m.pushStackElement();
				return m.pushEOL(m.getEOL() === '\n' ? 1 : 0);
			}
			return edit(m, list);
		};
		same(docs.map((m) => plain(apply(m))));
		same(events.map((x) => x.splice(0)));
		same(docs.map((m) => state(m, t % 61 === 0)));
		if (t % 113 === 0) snapshots.push([docs.map((m) => m.createVersionedSnapshot()), d.getValue()]);
	}
	docs.forEach((m) => m.dispose());
	for (const [snaps, text] of snapshots)
		for (const s of snaps) {
			assert.equal(s.getText(), text);
			for (let i = 0; i < 8; i++) {
				const a = random(text.length + 1);
				const b = a + random(text.length - a + 1);
				assert.equal(s.getTextBetweenOffsets(a, b), text.slice(a, b));
			}
		}
}
const start = Number(process.argv[2] ?? 1357);
const count = Number(process.argv[3] ?? 1);
for (let seed = start; seed < start + count; seed++) {
	for (const eol of ['\n', '\r\n']) {
		try {
			replay(eol, seed);
		} catch (error) {
			console.error({ seed, eol, action: step % 5000 });
			throw error;
		}
	}
}
assert.equal(step, count * 10000);
console.log('Seeds', start, 'through', start + count - 1, 'matched', step, 'steps');
const docs = open('a\n'.repeat(2400));
const large = '汉🚀\n'.repeat(70000);
const batch = Array.from({ length: 1800 }, (_, i) => [2 * i, 2 * i + 1, 'Y\n']).reverse();
for (const f of [
	(m) => edit(m, batch),
	(m) => edit(m, [[0, 0, large]]),
	(m) => m.undo(),
	(m) => m.redo(),
	(m) => edit(m, [[0, m.getValueLength(), '']]),
	(m) => m.undo(),
	(m) => m.redo(),
	(m) => edit(m, [[0, 0, '重开']]),
]) {
	same(docs.map((m) => plain(f(m))));
	same(docs.map((m) => state(m, false)));
}
docs.forEach((m) => m.dispose());
console.log(step, 'random steps, 1800 edits in one batch, 70000 LF paste, undo, redo and disposal matched');
for (const m of open('a\nb')) {
	edit(m, [[0, 0, 'X']]);
	const version = m.getAlternativeVersionId();
	m.pushEOL(1);
	m.pushEOL(0);
	assert.equal(m.getValue(), 'Xa\nb');
	assert.equal(m.getAlternativeVersionId(), version);
	m.undo();
	assert.equal(m.getValue(), 'a\nb');
	assert.equal(m.canUndo(), false);
	m.redo();
	assert.equal(m.getValue(), 'Xa\nb');
	m.dispose();
}

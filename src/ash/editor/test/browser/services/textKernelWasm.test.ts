import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Range } from '../../../common/core/range.js';
import { TextModel } from '../../../common/model/textModel.js';
import { PieceTreeTextBuffer } from '../../../common/model/pieceTreeTextBuffer/pieceTreeTextBuffer.js';
import type { TextKernelFactory } from '../../../common/model/pieceTreeTextBuffer/rustTextBuffer.js';
import { ValidAnnotatedEditOperation } from '../../../common/model.js';

const kernel = (async (): Promise<TextKernelFactory> => {
	const url = pathToFileURL('.build/text/web/ash_text.js');
	const bindings = await import(url.href);
	bindings.initSync({ module: await readFile(new URL('ash_text_bg.wasm', url)) });
	return () => new bindings.Store();
})();

suite('Editor text transactions in Wasm', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('nearby viewport reads share line starts through inline edits and invalidate on replay', async () => {
		const create = await kernel;
		let requests = 0;
		const initial = Array.from({ length: 420 }, (_, i) => 'line' + i + '😀').join('\n');
		using rust = new TextModel(initial, {
			textKernel: () => {
				const store = create();
				const starts = store.starts.bind(store);
				store.starts = (first, count) => { requests++; return starts(first, count); };
				return store;
			}
		});
		using ts = new TextModel(initial);
		const check = () => {
			for (const line of [150, 188, 151, 187, 150, 188]) {
				assert.equal(rust.getLineContent(line), ts.getLineContent(line));
				const position = { lineNumber: line, column: ts.getLineMaxColumn(line) };
				const offset = ts.getOffsetAt(position);
				assert.equal(rust.getOffsetAt(position), offset);
				assert.deepEqual(rust.getPositionAt(offset), ts.getPositionAt(offset));
			}
		};
		for (const line of [150, 1, 188, 419]) {
			const edits = [{ range: new Range(line, 2, line, 2), text: 'x😀' }];
			rust.applyOperations(edits);
			ts.applyOperations(edits);
			check();
			const previous = requests;
			check();
			assert.equal(requests, previous);
		}
		rust.undo();
		ts.undo();
		check();
		rust.redo();
		ts.redo();
		check();
		for (const eol of ['\n', '\r\n'] as const) {
			const text = 'a' + eol + '🦀' + eol;
			using buffer = new PieceTreeTextBuffer(text, eol, '', true, create);
			using reference = new PieceTreeTextBuffer(text, eol);
			buffer.getLineLength(1);
			for (let offset = 0; offset <= buffer.getLength(); offset++) {
				assert.deepEqual(buffer.getPositionAt(offset), reference.getPositionAt(offset));
			}
		}
	});

	test('line windows, snapshots and inverse edits survive compaction and disposal', async () => {
		const initial = '行😀\r\n'.repeat(300);
		const buffer = new PieceTreeTextBuffer(initial, '\r\n', '', true, await kernel);
		const paste = '界'.repeat(16385) + '\r\n';
		const expected = initial.slice(0, 640) + paste + initial.slice(640);
		try {
			const op = new ValidAnnotatedEditOperation(null, new Range(129, 1, 129, 1), paste, false, false, false);
			const edits = buffer.applyEdits([op], false, true);
			const snapshot = buffer.createSnapshot();
			buffer.compact();
			assert.equal(buffer.getLinesContent().join('\r\n'), expected);
			for (const line of [300, 129, 1, 2, 130, 131, 258, 302]) {
				assert.equal(buffer.getLineContent(line), expected.split('\r\n')[line - 1]);
			}
			const inverse = edits.reverseEdits![0]!;
			buffer.applyEdits([new ValidAnnotatedEditOperation(null, inverse.range, inverse.text, false, false, false)], false, false);
			assert.equal(buffer.createSnapshot().getText(), initial);
			buffer.dispose();
			assert.equal(snapshot.getText(), expected);
		} finally {
			buffer.dispose();
		}
	});

	test('captured page boundaries and BOM survive appends, replay and disposal', async () => {
		const model = new TextModel('\uFEFFa😀b', { textKernel: await kernel });
		const buffer = model.getTextBuffer();
		const paste = '中'.repeat(16383) + '😀' + 'x'.repeat(65536);
		const expected = '\uFEFFa' + paste + '😀b';
		const frozen = (() => {
			try {
				model.applyOperations([{ range: new Range(1, 2, 1, 2), text: paste }]);
				const first = buffer.createSnapshot(true);
				const second = buffer.createSnapshot();
				const stream = model.createSnapshot(true);
				const column = 2 + paste.length;
				model.applyOperations([{ range: new Range(1, column, 1, column), text: 'tail' }]);
				assert.equal(buffer.createSnapshot().getText(), 'a' + paste + 'tail😀b');
				model.undo();
				buffer.maintain();
				model.redo();
				return { first, second, stream };
			} finally {
				model.dispose();
			}
		})();
		const { first, second, stream } = frozen;
		for (const i of [0, 1, 2, 16384, 16385, 16386, 65535, expected.length - 3, expected.length]) {
			const end = Math.min(expected.length, i + 4);
			assert.equal(first.getTextBetweenOffsets(i, end), expected.slice(i, end));
			assert.equal(first.getTextBetweenOffsets(i, i), '');
		}
		assert.equal(first.getTextBetweenOffsets(0, 1), '\uFEFF');
		assert.throws(() => first.getTextBetweenOffsets(-1, 0), RangeError);
		assert.throws(() => first.getTextBetweenOffsets(0, first.length + 1), RangeError);
		assert.equal(second.getText(), expected.slice(1));
		let value = '';
		for (let chunk = stream.read(); chunk !== null; chunk = stream.read()) value += chunk;
		assert.equal(value, expected);
	});

	test('single-line scalar resolution preserves clamping and UTF-16 boundaries', async () => {
		for (const [line, a, b] of [[1, 2, 3], [1, 3, 4], [1, 4, 2], [2, 1, 99], [9, 1, 3]] as const) {
			using rust = new TextModel('a😀b\n界\n', { textKernel: await kernel });
			using ts = new TextModel(rust.getText());
			const range = { startLineNumber: line, endLineNumber: line, startColumn: a, endColumn: b };
			const edits = [{ range, text: '字' }];
			assert.deepEqual(rust.applyOperations(edits), ts.applyOperations(edits));
			assert.equal(rust.getText(), ts.getText());
			assert.deepEqual(rust.undo(), ts.undo());
			assert.equal(rust.getText(), ts.getText());
		}
	});

	test('single LF replacement keeps ranges, split sources and reopened undo consistent', async () => {
		const textKernel = await kernel;
		using rust = new TextModel('a😀b\nsecond\ntail', { textKernel });
		using ts = new TextModel(rust.getText());
		for (const [range, text] of [
			[new Range(1, 3, 1, 4), '界'],
			[new Range(1, 1, 1, 4), 'x\n😀'],
			[new Range(2, 1, 3, 2), 'a\nb\nc'],
			[new Range(1, 2, 2, 1), ''],
		] as const) {
			const operations = [{ range, text }];
			assert.deepEqual(rust.applyOperations(operations), ts.applyOperations(operations));
			assert.equal(rust.getText(), ts.getText());
		}
		const saved = rust.createUndoRedoSnapshot()!;
		using wrong = new TextModel(rust.getText() + '!', { textKernel });
		assert.equal(wrong.restoreUndoRedoSnapshot(saved), false);
		using reopened = new TextModel(rust.getText(), { textKernel });
		assert.equal(reopened.restoreUndoRedoSnapshot(saved), true);
		using reference = new TextModel(ts.getText());
		assert.equal(reference.restoreUndoRedoSnapshot(ts.createUndoRedoSnapshot()!), true);
		while (reference.canUndo()) {
			assert.deepEqual(reopened.undo(), reference.undo());
			assert.equal(reopened.getText(), reference.getText());
		}
		while (reference.canRedo()) {
			assert.deepEqual(reopened.redo(), reference.redo());
			assert.equal(reopened.getText(), reference.getText());
		}
	});

	test('typing endpoint is invalidated after surrogate insertion, replay and reset', async () => {
		using model = new TextModel('xy', { textKernel: await kernel });
		const insert = (column: number, text: string) => model.applyOperations([{ range: new Range(1, column, 1, column), text }]);
		insert(2, 'ab');
		insert(4, '\ud800');
		insert(5, '!');
		assert.equal(model.getText(), 'xab!\ud800y');
		model.undo();
		model.undo();
		insert(4, '\n');
		assert.equal(model.getPositionAt(4).lineNumber, 2);
		model.setValue('a');
		insert(4, 'b');
		assert.equal(model.getText(), 'ab');
	});

	test('reopening across backends retains history, line identities and BOM', async () => {
		const textKernel = await kernel;
		for (const rustFirst of [false, true]) {
			const original = '\uFEFFfirst\nsecond';
			using source = new TextModel(original, rustFirst ? { textKernel } : {});
			const id = source.getLineId(1);
			source.applyOperations([{ range: new Range(1, 1, 1, 1), text: '汉😀\n' }]);
			const history = source.createUndoRedoSnapshot()!;
			using target = new TextModel(source.getValue(undefined, true), rustFirst ? {} : { textKernel });
			assert.equal(target.restoreUndoRedoSnapshot(history), true);
			target.undo();
			assert.equal(target.getValue(undefined, true), original);
			assert.equal(target.getLineId(1), id);
			target.redo();
			assert.equal(target.getValue(), source.getValue());
			assert.equal(target.getLineIndex(id), 2);
		}
	});
});

suite('Rust history integration', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('bulk replay shares backing pages, branches discard redo, reset binds a new history', async () => {
		const create = await kernel;
		let store = create();
		let opens = 0;
		using model = new TextModel('a😀b\nc😀d', {
			textKernel: () => {
				if (opens++) store = create();
				return store;
			},
			historyLimit: { transactions: 2 },
		});
		const buffer = model.getTextBuffer();
		const initial = model.getValue();
		model.applyOperations([
			{ range: new Range(2, 3, 2, 3), text: '中' },
			{ range: new Range(1, 3, 1, 4), text: 'X' },
		]);
		assert.equal(model.getValue(), 'aXb\nc中😀d');
		const committed = store.spans(0, model.getValueLength());
		assert.equal(store.history_len(false), 1);
		model.undo();
		assert.equal(model.getValue(), initial);
		assert.equal(store.history_len(true), 1);
		assert.deepEqual([...store.spans(0, initial.length)], [0, initial.length]);
		model.redo();
		assert.deepEqual(store.spans(0, model.getValueLength()), committed);
		model.undo();
		model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'branch' }]);
		assert.equal(store.history_len(true), 0);
		model.setValue('reset');
		assert.notEqual(model.getTextBuffer(), buffer);
		assert.equal(opens, 2);
		assert.equal(model.canUndo(), false);
		for (const text of ['1', '2', '3']) model.applyOperations([{ range: new Range(1, 1, 1, 1), text }]);
		assert.equal(store.history_len(false), 2);
		model.undo();
		model.undo();
		assert.equal(model.getValue(), '1reset');
		assert.equal(model.canUndo(), false);
	});

	test('undo beyond the root window and after compaction keeps text and identities', async () => {
		using model = new TextModel('tail', { textKernel: await kernel });
		const id = model.getLineId(0);
		for (let i = 0; i < 96; i++) model.applyOperations([{ range: new Range(1, 1, 1, 1), text: i + '\n' }]);
		const expected = model.getValue();
		for (let i = 0; i < 96; i++) model.undo();
		assert.equal(model.getValue(), 'tail');
		assert.equal(model.getLineId(0), id);
		for (let i = 0; i < 96; i++) model.redo();
		assert.equal(model.getValue(), expected);
		model.getTextBuffer().maintain();
		model.undo();
		assert.equal(model.getLineContent(1), '94');
		model.redo();
		assert.equal(model.getValue(), expected);
	});
});

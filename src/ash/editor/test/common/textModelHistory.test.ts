import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Range } from '../../common/core/range.js';
import { Selection } from '../../common/core/selection.js';
import { TextModel } from '../../common/model/textModel.js';
import { UndoRedoGroup } from '../../../platform/undoRedo/common/undoRedo.js';

test('Same-text forced replacements move markers and keep their alternative versions through undo and redo', () => {
	using model = new TextModel('same.ts');
	const marker = model.deltaDecorations([], [{ range: new Range(1, 3, 1, 3), options: { description: 'replacement-marker' } }])[0]!;
	const before = model.getAlternativeVersionId();
	const events: number[] = [];
	using listener = model.onDidChangeContent(() => events.push(model.getAlternativeVersionId()));
	model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: 'same.ts', forceMoveMarkers: true }], () => null);
	model.pushStackElement();
	const after = model.getAlternativeVersionId();
	assert.notEqual(after, before);
	assert.equal(model.getText(), 'same.ts');
	assert.equal(model.getDecorationRange(marker)!.startColumn, 8);
	model.undo();
	assert.equal(model.getText(), 'same.ts');
	assert.equal(model.getAlternativeVersionId(), before);
	model.redo();
	assert.equal(model.getText(), 'same.ts');
	assert.equal(model.getAlternativeVersionId(), after);
	assert.deepEqual(events, [after, before, after]);
});

test('TextModel applyEdits bypasses history and returns identified inverse operations', () => {
	using model = new TextModel('abc');
	const identifier = { major: 7, minor: 3 };
	const inverse = model.applyEdits([{
		identifier,
		range: new Range(1, 2, 1, 3),
		text: 'X',
		forceMoveMarkers: true,
		isAutoWhitespaceEdit: true,
		_isTracked: true,
	}], true);

	assert.equal(model.getText(), 'aXc');
	assert.equal(model.canUndo(), false);
	assert.deepEqual(inverse.map(operation => ({
		identifier: operation.identifier,
		range: operation.range,
		text: operation.text,
	})), [{
		identifier,
		range: new Range(1, 2, 1, 3),
		text: 'b',
	}]);

	model.applyEdits(inverse);
	assert.equal(model.getText(), 'abc');
	assert.equal(model.canUndo(), false);
});

test('restoring history preserves current logical line identities and cached snapshots', () => {
	using original = new TextModel('a');
	original.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n' }]);
	original.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n' }]);
	const ids = [0, 1, 2].map(index => original.getLineId(index));
	const snapshot = original.createUndoRedoSnapshot()!;
	assert.deepEqual(Object.keys(snapshot.lineIds!), []);
	using reopened = new TextModel(original.getText());
	void reopened.lineDocument;
	assert.equal(reopened.restoreUndoRedoSnapshot(snapshot), true);
	assert.deepEqual([0, 1, 2].map(index => reopened.lineDocument.lines.at(index)!.id), ids);
	assert.deepEqual(ids.map(id => reopened.getLineIndex(id)), [0, 1, 2]);
	reopened.undo();
	reopened.redo();
	assert.deepEqual([0, 1, 2].map(index => reopened.lineDocument.lines.at(index)!.id), ids);
});

test('restored line identity generation skips a large retired history without exhausting retries', () => {
	using original = new TextModel('a');
	original.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n'.repeat(1_100) }]);
	const retiredId = original.getLineId(1_100);
	original.undo();
	using reopened = new TextModel(original.getText());
	assert.equal(reopened.restoreUndoRedoSnapshot(original.createUndoRedoSnapshot()!), true);
	reopened.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n' }]);
	assert.equal(reopened.lineDocument.getText(), 'a\n');
	assert.notEqual(reopened.getLineId(1), retiredId);
	assert.equal(reopened.getLineIndex(reopened.getLineId(1)), 1);
});

for (const direction of ['undo', 'redo'] as const) {
	test(`restored ${direction} history reserves line identities before new edits`, () => {
		using original = new TextModel('a');
		original.applyOperations([{ range: new Range(1, 2, 1, 2), text: '\n' }]);
		original.applyOperations([{ range: new Range(2, 1, 2, 1), text: '\n' }]);
		if (direction === 'redo') {
			original.undo();
			original.undo();
		}
		using reopened = new TextModel(original.getText());
		assert.equal(reopened.restoreUndoRedoSnapshot(original.createUndoRedoSnapshot()!), true);
		if (direction === 'undo') {
			reopened.undo();
		} else {
			reopened.redo();
		}
		const retainedIds = [reopened.getLineId(0), reopened.getLineId(1)];
		reopened.applyOperations([{ range: new Range(2, 1, 2, 1), text: '\n' }]);
		const ids = [0, 1, 2].map(index => reopened.getLineId(index));
		assert.equal(new Set(ids).size, 3);
		assert.deepEqual(ids.slice(0, 2), retainedIds);
		assert.deepEqual(ids.map(id => reopened.getLineIndex(id)), [0, 1, 2]);
		assert.equal(reopened.lineDocument.getText(), 'a\n\n');
		reopened.undo();
		assert.equal(reopened.getText(), 'a\n');
		reopened.redo();
		assert.deepEqual([0, 1, 2].map(index => reopened.lineDocument.lines.at(index)!.id), ids);
	});
}

test('TextModel history restores cursor state through undo, redo, and cancellation', () => {
	using model = new TextModel('abc');
	const before = [new Selection(1, 2, 1, 2)];
	const after = [new Selection(1, 3, 1, 3)];
	const identifier = { major: 2, minor: 4 };
	const resulting = model.pushEditOperations(before, [{
		identifier,
		range: new Range(1, 2, 1, 2),
		text: 'X',
	}], inverseOperations => {
		assert.deepEqual(inverseOperations.map(operation => operation.identifier), [identifier]);
		return after;
	});
	model.pushStackElement();

	assert.deepEqual(resulting, after);
	assert.equal(model.getText(), 'aXbc');
	const undo = model.undo();
	assert.equal(model.getText(), 'abc');
	assert.deepEqual(undo?.resultingSelection, before);
	const redo = model.redo();
	assert.equal(model.getText(), 'aXbc');
	assert.deepEqual(redo?.resultingSelection, after);

	model.pushStackElement();
	const group = new UndoRedoGroup();
	const cancellationBefore = [new Selection(1, 1, 1, 1)];
	model.beginHistoryRevision(group);
	model.pushEditOperations(cancellationBefore, [{
		range: new Range(1, 1, 1, 1),
		text: 'Y',
	}], () => [new Selection(1, 2, 1, 2)], group);
	const cancellation = model.cancelHistoryRevision(group);

	assert.equal(model.getText(), 'aXbc');
	assert.deepEqual(cancellation?.resultingSelection, cancellationBefore);
});

test('TextModel pushStackElement and popStackElement control the current undo step', () => {
	using model = new TextModel('abcd');
	model.pushEditOperations(null, [{ range: new Range(1, 1, 1, 2), text: 'A' }], () => null);
	model.pushStackElement();
	model.pushEditOperations(null, [{ range: new Range(1, 4, 1, 5), text: 'D' }], () => null);
	model.popStackElement();
	model.pushEditOperations(null, [{ range: new Range(1, 2, 1, 3), text: 'B' }], () => null);

	model.undo();
	assert.equal(model.getText(), 'Abcd');
	model.undo();
	assert.equal(model.getText(), 'abcd');
});

test('Rejected and empty edit batches preserve an open undo step and its selections', () => {
	using model = new TextModel('');
	const before = [new Selection(1, 1, 1, 1)];
	const afterFirst = [new Selection(1, 2, 1, 2)];
	const afterSecond = [new Selection(1, 3, 1, 3)];
	model.pushEditOperations(before, [{ range: new Range(1, 1, 1, 1), text: 'a' }], () => afterFirst);
	const version = model.getVersionId();

	assert.throws(() => model.applyOperations([
		{ range: new Range(1, 2, 1, 2), text: 'X' },
		{ range: new Range(1, 2, 1, 2), text: 'Y' },
	]), /must not overlap/);
	assert.equal(model.applyOperations([]), undefined);
	assert.deepEqual({ text: model.getText(), version: model.getVersionId() }, { text: 'a', version });

	model.pushEditOperations(afterFirst, [{ range: new Range(1, 2, 1, 2), text: 'b' }], () => afterSecond);
	const undo = model.undo();
	assert.deepEqual({ text: model.getText(), selection: undo?.resultingSelection }, { text: '', selection: before });
	const redo = model.redo();
	assert.deepEqual({ text: model.getText(), selection: redo?.resultingSelection }, { text: 'ab', selection: afterSecond });
});

test('TextModel replays deterministic history across changing line maps', () => {
	using model = new TextModel('seed\ntext');
	const states = [model.getText()];
	const random = createRandom(0x5e7a);

	for (let index = 0; index < 200; index += 1) {
		const length = model.getText().length;
		const startOffset = Math.floor(random() * (length + 1));
		const deleteLength = index % 3 === 0 && startOffset < length
			? 1
			: 0;
		const insertedText = deleteLength > 0
			? ''
			: index % 5 === 0
				? `\r\n${index}`
				: String.fromCharCode(97 + index % 26);
		model.applyOperations([{
			range: Range.fromPositions(
				model.positionAt(startOffset),
				model.positionAt(startOffset + deleteLength),
			),
			text: insertedText,
		}]);
		states.push(model.getText());
	}

	for (let index = states.length - 2; index >= 0; index -= 1) {
		model.undo();
		assert.equal(model.getText(), states[index]);
	}
	for (let index = 1; index < states.length; index += 1) {
		model.redo();
		assert.equal(model.getText(), states[index]);
	}
});

test('TextModel keeps transaction identity across undo and redo', () => {
	using model = new TextModel('abc');
	const first = model.applyOperations([{
		range: Range.fromPositions(model.positionAt(0)),
		text: 'X',
	}]);
	const second = model.applyOperations([{
		range: Range.fromPositions(model.positionAt(2)),
		text: 'Y',
	}]);
	const undoSecond = model.undo();
	const undoFirst = model.undo();
	const redoFirst = model.redo();

	assert.deepEqual({
		first: first?.transactionId,
		second: second?.transactionId,
		undoSecond: undoSecond?.transactionId,
		undoFirst: undoFirst?.transactionId,
		redoFirst: redoFirst?.transactionId,
	}, {
		first: 1,
		second: 2,
		undoSecond: 2,
		undoFirst: 1,
		redoFirst: 1,
	});
});

function createRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return state / 0x1_0000_0000;
	};
}


test('collaboration participant rejects changes before buffer mutation and owns history only for its lease', () => {
	using model = new TextModel('before');
	model.pushEditOperations(null, [{ range: new Range(1, 7, 1, 7), text: ' seed' }], null);
	let reject = true, undoCalls = 0, redoCalls = 0, changes = 0;
	using listener = model.onDidChangeContent(() => changes++);
	const lease = model.registerEditParticipant({
		beforeEdit: edits => { assert.ok(edits.every(edit => edit.startOffset <= edit.endOffset)); if (reject) throw new Error('Read only'); },
		canUndo: () => true, canRedo: () => true,
		undo: () => { undoCalls++; return undefined; }, redo: () => { redoCalls++; return undefined; },
	});
	assert.throws(() => model.registerEditParticipant({ beforeEdit() { }, canUndo: () => false, canRedo: () => false, undo: () => undefined, redo: () => undefined }), /already attached/);
	const version = model.getVersionId();
	assert.throws(() => model.pushEditOperations(null, [{ range: new Range(1, 1, 1, 1), text: 'bad' }], null), /Read only/);
	assert.equal(model.getValue(), 'before seed');
	assert.equal(model.getVersionId(), version);
	assert.equal(changes, 0);
	reject = false;
	model.pushEditOperations(null, [{ range: new Range(1, 1, 1, 1), text: 'ok ' }], null);
	assert.equal(changes, 1);
	assert.equal(model.createUndoRedoSnapshot(), undefined);
	model.undo(); model.redo();
	assert.equal(undoCalls, 1); assert.equal(redoCalls, 1);
	lease.dispose();
	assert.equal(model.canUndo(), false); assert.equal(model.canRedo(), false);
	model.pushEditOperations(null, [{ range: new Range(1, 1, 1, 1), text: 'local ' }], null);
	model.undo();
	assert.equal(model.getValue(), 'ok before seed');
});

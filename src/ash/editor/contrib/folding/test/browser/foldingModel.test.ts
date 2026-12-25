import assert from 'node:assert/strict';
import { test } from 'mocha';
import { EditorFoldingModel } from '../../browser/foldingModel.js';
import { EditorFoldingRangeSource } from '../../browser/foldingRanges.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { EditorHiddenRangeModel } from '../../browser/hiddenRangeModel.js';

test('column edits and unchanged provider results retain fold state without rereading all tracked coordinates', () => {
	using model = new TextModel('header\nbody\nend\nother');
	let updating = false, reads = 0, notifications = 0;
	using before = model.onDidChangeContent(() => updating = true);
	using folding = new EditorFoldingModel(model);
	using hidden = new EditorHiddenRangeModel(model, folding);
	using after = model.onDidChangeContent(() => updating = false);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 2 }]);
	folding.toggleAtLine(0);
	using listener = folding.onDidChange(() => notifications++);
	const original = model.positionAt;
	model.positionAt = function (offset) { if (updating) reads++; return original.call(this, offset); };
	try {
		model.applyEdits([{ range: new Range(1, 2, 1, 2), text: 'name' }]);
		assert.equal(reads, 0);
		folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 2 }]);
		assert.equal(notifications, 0);
		assert.equal(folding.regions[0].collapsed, true);
		assert.deepEqual(hidden.hiddenRanges, [new Range(2, 1, 3, 1)]);
		model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'prefix\n' }]);
		assert.deepEqual(hidden.hiddenRanges, [new Range(3, 1, 4, 1)]);
		folding.setProviderRanges([{ startLineIndex: 1, endLineIndex: 3 }]);
		assert.equal(folding.regions[0].collapsed, true);
	} finally { model.positionAt = original; }
});

test('Folding model tracks line boundaries across edits and removes deleted ranges', () => {
	const model = new TextModel('before\nheader\nbody\nend\nafter');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([{ startLineIndex: 1, endLineIndex: 3, collapsed: true }]);

	model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (0) + 1)), text: 'new\n' }]);
	assert.deepEqual(folding.regions, [{
		startLineIndex: 2,
		endLineIndex: 4,
		collapsed: true,
		source: EditorFoldingRangeSource.Provider,
	}]);

	model.applyEdits([{ range: Range.fromPositions(new Position((2) + 1, (0) + 1), new Position((5) + 1, (0) + 1)), text: '' }]);
	assert.deepEqual(folding.regions, []);
});

test('Folding model rejects crossing and single-line ranges', () => {
	const model = new TextModel('0\n1\n2\n3\n4');
	using folding = new EditorFoldingModel(model);
	assert.throws(() => folding.setRanges([{ startLineIndex: 0, endLineIndex: 3 }, { startLineIndex: 2, endLineIndex: 4 }]));
	assert.throws(() => folding.setRanges([{ startLineIndex: 1, endLineIndex: 1 }]));
});

test('Folding rejects an ancestor crossing after a completed child without replacing existing ranges', () => {
	using model = new TextModel('0\n1\n2\n3\n4\n5\n6\n7\n8');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 6, collapsed: true }]);
	const before = folding.regions;
	assert.throws(() => folding.setRanges([
		{ startLineIndex: 0, endLineIndex: 6 },
		{ startLineIndex: 1, endLineIndex: 2 },
		{ startLineIndex: 3, endLineIndex: 8 },
	]), /nested or disjoint/u);
	assert.deepEqual(folding.regions, before);
});

test('Folding model retains matching provider collapse state while replacing provider ranges', () => {
	const model = new TextModel('header\nbody\nend');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 2, collapsed: true }]);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 2 }]);
	assert.equal(folding.regions[0]?.collapsed, true);
	assert.equal(folding.toggleContainingLine(1)?.collapsed, false);
});

test('Folding memento restores collapsed and manual ranges across provider updates', () => {
	using model = new TextModel('outer\n  inner\n  end inner\nend outer\nother');
	using folding = new EditorFoldingModel(model);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 3 }]);
	folding.toggleAtLine(0);
	folding.addManualRange(1, 2);
	folding.toggleAtLine(1);
	const saved = folding.getMemento();
	assert.deepEqual(saved?.map(range => ({ start: range.startLineNumber, end: range.endLineNumber, collapsed: range.isCollapsed, source: range.source })), [
		{ start: 1, end: 4, collapsed: true, source: EditorFoldingRangeSource.Provider },
		{ start: 2, end: 3, collapsed: false, source: EditorFoldingRangeSource.Manual },
	]);

	folding.setRanges([]);
	folding.applyMemento(saved!);
	assert.deepEqual(folding.regions.map(region => ({ collapsed: region.collapsed, source: region.source })), [
		{ collapsed: true, source: EditorFoldingRangeSource.Provider },
		{ collapsed: false, source: EditorFoldingRangeSource.Manual },
	]);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 3 }]);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, false]);

	model.applyEdits([{ range: Range.fromPositions(new Position(2, 1), new Position(3, 12)), text: 'changed\nchanged end' }]);
	folding.setRanges([]);
	folding.applyMemento(saved!);
	assert.deepEqual(folding.regions, []);
});

test('Folding model recursively changes only the innermost containing hierarchy', () => {
	using model = new TextModel('outer\nchild\ngrandchild\nend child\nend outer\nunrelated\nbody');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([
		{ startLineIndex: 0, endLineIndex: 4 },
		{ startLineIndex: 1, endLineIndex: 3 },
		{ startLineIndex: 2, endLineIndex: 3 },
		{ startLineIndex: 5, endLineIndex: 6 },
	]);

	assert.equal(folding.collapseContainingRegionRecursively(1)?.startLineIndex, 1);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true, true, false]);
	assert.equal(folding.expandContainingRegionRecursively(1)?.startLineIndex, 1);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, false, false]);
	assert.equal(folding.collapseContainingRegionRecursively(6)?.startLineIndex, 5);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, false, true]);
});

test('Manual folding ranges persist through provider replacement and reject crossing boundaries', () => {
	using model = new TextModel('outer\nmanual start\nbody\nmanual end\nend');
	using folding = new EditorFoldingModel(model);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 4 }]);

	assert.equal(folding.addManualRange(1, 3)?.source, EditorFoldingRangeSource.Manual);
	assert.equal(folding.addManualRange(2, 4), undefined);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 4 }]);
	assert.deepEqual(folding.regions.map(region => [region.startLineIndex, region.endLineIndex, region.source]), [
		[0, 4, EditorFoldingRangeSource.Provider],
		[1, 3, EditorFoldingRangeSource.Manual],
	]);
	folding.removeManualRanges([new Range(3, 1, 3, 1)]);
	assert.equal(folding.regions.length, 1);
});

test('Folding a level preserves other levels and skips the selected scopes', () => {
	using model = new TextModel('outer\nchild\ngrandchild\nend grandchild\nend child\nend outer\nother\nbody');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([
		{ startLineIndex: 0, endLineIndex: 5 },
		{ startLineIndex: 1, endLineIndex: 4 },
		{ startLineIndex: 2, endLineIndex: 3 },
		{ startLineIndex: 6, endLineIndex: 7 },
	]);

	assert.equal(folding.collapseToLevel(2), true);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true, false, false]);
	assert.equal(folding.collapseToLevel(1, [6]), true);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, true, false, false]);
	folding.setAllCollapsed(false);
	assert.equal(folding.collapseToLevel(2, [2]), false);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, false, false]);
	assert.throws(() => folding.collapseToLevel(0), /positive safe integer/);
});

test('Repeated folding moves from a collapsed child to its expanded parent', () => {
	using model = new TextModel('outer\n  inner\n    child\n  end\nend');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 4 }, { startLineIndex: 1, endLineIndex: 2 }]);
	folding.setContainingLinesCollapsed([1, 2], true);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true]);
	folding.setContainingLinesCollapsed([1, 2], true);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, true]);
	folding.setContainingLinesCollapsed([1], true);
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, true]);
});

test('Explicit folding depth counts unchanged scopes and preserves unrelated branches', () => {
	using model = new TextModel('outer\n  inner\n    leaf\n      body\n  sibling\n    body\nend\nother\n  body');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([
		{ startLineIndex: 0, endLineIndex: 5 },
		{ startLineIndex: 1, endLineIndex: 3 },
		{ startLineIndex: 2, endLineIndex: 3 },
		{ startLineIndex: 4, endLineIndex: 5 },
		{ startLineIndex: 7, endLineIndex: 8 },
	]);

	folding.setContainingLinesCollapsed([1, 2], true, { levels: 2, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true, true, false, false]);
	folding.setContainingLinesCollapsed([1], true, { levels: 1, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true, true, false, false]);
	folding.setContainingLinesCollapsed([0], false, { levels: 2, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, true, false, false]);
	folding.setContainingLinesCollapsed([2, 3], true, { levels: 2, direction: 'up' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, true, true, false, false]);
	folding.setContainingLinesCollapsed([2], true, { levels: 3, direction: 'up' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, true, true, false, false]);
	folding.setContainingLinesCollapsed([3], false, { levels: 2, direction: 'up' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, false, false, false, false]);
});

test('Folding targets are merged before publishing one change and ignore lines outside ranges', () => {
	using model = new TextModel('outer\n  inner\n    body\nend');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 2 }, { startLineIndex: 1, endLineIndex: 2 }]);
	let changes = 0;
	using listener = folding.onDidChange(() => changes++);
	folding.setContainingLinesCollapsed([-1, 30, 3], true, { levels: 2, direction: 'down' });
	assert.equal(changes, 0);
	folding.setContainingLinesCollapsed([1, 2, 1], true, { levels: 2, direction: 'up' });
	assert.deepEqual({ changes, collapsed: folding.regions.map(region => region.collapsed) }, { changes: 1, collapsed: [true, true] });
	folding.setContainingLinesCollapsed([0, 1, 2], false, { levels: 2, direction: 'down' });
	assert.deepEqual({ changes, collapsed: folding.regions.map(region => region.collapsed) }, { changes: 2, collapsed: [false, false] });
});

test('Empty explicit line lists use document depth only for downward folding', () => {
	using model = new TextModel('outer\n  inner\n    body\nother\n  body');
	using folding = new EditorFoldingModel(model);
	folding.setRanges([
		{ startLineIndex: 0, endLineIndex: 2 },
		{ startLineIndex: 1, endLineIndex: 2 },
		{ startLineIndex: 3, endLineIndex: 4 },
	]);
	folding.setContainingLinesCollapsed([], true);
	folding.setContainingLinesCollapsed([], true, { levels: 3, direction: 'up' });
	folding.setContainingLinesCollapsed([], true, { levels: 1, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, false]);
	folding.setContainingLinesCollapsed([], true, { levels: 2, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [true, false, true]);
	folding.setContainingLinesCollapsed([], false, { levels: 3, direction: 'down' });
	assert.deepEqual(folding.regions.map(region => region.collapsed), [false, false, false]);
});

test('Manual folds collapse on creation and removal respects cursor and selection scopes', () => {
	using model = new TextModel('outer\none\ntwo\nthree\nfour\nfive\nend\nafter');
	using folding = new EditorFoldingModel(model);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 6 }]);
	assert.equal(folding.addManualRange(1, 4)?.collapsed, true);
	assert.equal(folding.addManualRange(2, 3)?.collapsed, true);
	assert.equal(folding.addManualRange(5, 6)?.collapsed, true);
	folding.removeManualRanges([new Range(4, 1, 4, 1)]);
	assert.deepEqual(folding.regions.map(region => region.startLineIndex), [0, 1, 5]);
	folding.removeManualRanges([new Range(3, 1, 6, 2)]);
	assert.deepEqual(folding.regions.map(region => region.startLineIndex), [0]);
	folding.addManualRange(1, 4);
	folding.addManualRange(2, 3);
	folding.removeManualRanges([new Range(8, 1, 8, 2)]);
	assert.equal(folding.regions.length, 3);
	folding.removeManualRanges([new Range(8, 1, 8, 1)]);
	assert.deepEqual(folding.regions.map(region => region.source), [EditorFoldingRangeSource.Provider]);
});

test('scroll readers share fold snapshots until text or collapse state changes', () => {
	using model = new TextModel('head\nbody\nend');
	using folding = new EditorFoldingModel(model);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 2 }]);
	const initial = folding.regions;
	assert.equal(folding.regions, initial);
	folding.toggleAtLine(0);
	assert.equal(initial[0].collapsed, false);
	assert.equal(folding.regions[0].collapsed, true);
	const collapsed = folding.regions;
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'new\n' }]);
	assert.notEqual(folding.regions, collapsed);
	assert.equal(folding.regions[0].startLineIndex, 1);
});

test('manual headers take priority and temporarily missing collapsed providers recover', () => {
	using model = new TextModel('a\nb\nc\nd\ne\nf\ng');
	using folding = new EditorFoldingModel(model);
	folding.addManualRange(1, 3);
	folding.setProviderRanges([{ startLineIndex: 0, endLineIndex: 2 }, { startLineIndex: 1, endLineIndex: 4 }, { startLineIndex: 4, endLineIndex: 5 }]);
	assert.deepEqual(folding.regions.map(r => [r.startLineIndex, r.endLineIndex]), [[1, 3], [4, 5]]);
	folding.toggleAtLine(4);
	folding.setProviderRanges([]);
	assert.equal(folding.regions[1].source, EditorFoldingRangeSource.Recovered);
	folding.setProviderRanges([{ startLineIndex: 4, endLineIndex: 6 }], [new Range(6, 1, 6, 1)]);
	assert.equal(folding.regions[1].source, EditorFoldingRangeSource.Provider);
	assert.equal(folding.regions[1].collapsed, false);
});

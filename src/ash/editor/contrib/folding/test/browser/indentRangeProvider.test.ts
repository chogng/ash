import assert from 'node:assert/strict';
import { test } from 'mocha';
import { EditorFoldingRangeSource } from '../../browser/foldingRanges.js';
import { computeEditorIndentFoldingRanges } from '../../browser/indentRangeProvider.js';
import { TextModel } from '../../../../common/model/textModel.js';

test('Indent folding creates nested ranges and keeps blank lines in their parent body', () => {
	using model = new TextModel('root\n  child\n    body\n\n  sibling\nafter');
	assert.deepEqual(computeEditorIndentFoldingRanges(model), [{
		startLineIndex: 1,
		endLineIndex: 3,
		collapsed: false,
		source: EditorFoldingRangeSource.Provider,
	}, {
		startLineIndex: 0,
		endLineIndex: 4,
		collapsed: false,
		source: EditorFoldingRangeSource.Provider,
	}]);
});

test('Indent folding expands tabs and validates tab size', () => {
	using model = new TextModel('root\n\tchild\nlast');
	assert.deepEqual(computeEditorIndentFoldingRanges(model, { tabSize: 2 }), [{
		startLineIndex: 0,
		endLineIndex: 1,
		collapsed: false,
		source: EditorFoldingRangeSource.Provider,
	}]);
	assert.throws(() => computeEditorIndentFoldingRanges(model, { tabSize: 0 }), RangeError);
});

test('off-side blocks stop before separator lines and markers contain independent indentation', () => {
	using model = new TextModel('section\n  begin\nline\n  body\n\nend\n\nnext');
	const markers = { start: /^\s*begin/g, end: /^end/g };
	const ranges = computeEditorIndentFoldingRanges(model, { offSide: true, markers });
	assert.deepEqual(ranges.map(r => [r.startLineIndex, r.endLineIndex]).sort(), [[0, 5], [1, 5], [2, 3]]);
	assert.equal(markers.start.lastIndex, 0);
});

test('a blank separator alone never makes a fold and the shallowest indentation wins a limit', () => {
	using model = new TextModel('  nested\n    child\nnext\n\nroot\n  body');
	let total = 0;
	const ranges = computeEditorIndentFoldingRanges(model, { limit: 1, report: count => total = count });
	assert.equal(total, 2);
	assert.deepEqual(ranges.map(r => [r.startLineIndex, r.endLineIndex]), [[4, 5]]);
});

test('bulk scanning keeps CRLF, anchored markers, trailing blanks and the last line distinct', () => {
	using model = new TextModel([...Array(300).fill('plain'), 'begin', 'end', 'outer', '\tinner', ''].join('\r\n'));
	const ranges = computeEditorIndentFoldingRanges(model, { markers: { start: /^begin$/, end: /^end$/ }, offSide: true });
	assert.deepEqual(ranges.map(r => [r.startLineIndex, r.endLineIndex]), [[300, 301], [302, 303]]);
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'mocha';
import { Range } from '../../../../common/core/range.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { IndentIndex } from '../../browser/foldingIndex.js';
import { computeEditorIndentFoldingRanges } from '../../browser/indentRangeProvider.js';

test('Wasm folds track coalesced edits, shifts, undo and unchanged line facts', async () => {
	const url = pathToFileURL('.build/folding/web/ash_folding.js');
	const bindings = await import(url.href);
	bindings.initSync({ module: await readFile(new URL('ash_folding_bg.wasm', url)) });
	using model = new TextModel('a\n  b\n    c\n\nd\n  e\nf');
	const options = { offSide: true, limit: 100 };
	const index = new IndentIndex(bindings, options, options.limit);
	using listener = model.onDidChangeContent(change => index.change(change, model.lineCount));
	const check = () => assert.deepEqual(index.compute(model), [...computeEditorIndentFoldingRanges(model, options)].sort((a, b) => a.startLineIndex - b.startLineIndex));
	try {
		check();
		const first = index.compute(model);
		model.applyOperations([{ range: new Range(2, 4, 2, 4), text: 'extra' }]);
		assert.strictEqual(index.compute(model), first);
		model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'before\n' }]);
		model.applyOperations([{ range: new Range(7, 1, 7, 3), text: '' }]);
		check();
		assert.ok(model.undo());
		check();
		model.applyOperations([{ range: new Range(1, 1, 2, 1), text: '' }]);
		check();
	} finally {
		index.dispose();
	}
});

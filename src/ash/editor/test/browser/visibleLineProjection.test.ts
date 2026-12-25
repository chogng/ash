import { registerTestCodeEditorFeatures } from '../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { EditorLineWrapping } from '../../common/config/editorOptions.js';
import { FontInfo } from '../../common/config/fontInfo.js';
import { ViewModelLinesFromProjectedModel } from '../../common/viewModel/viewModelLines.js';
import { DOMLineBreaksComputerFactory } from '../../browser/view/domLineBreaksComputer.js';
import { EditorFoldingModel } from '../../contrib/folding/browser/foldingModel.js';
import { EditorHiddenRangeModel } from '../../contrib/folding/browser/hiddenRangeModel.js';
import { TextModel } from '../../common/model/textModel.js';
import { Position } from '../../common/core/position.js';
import { Range } from '../../common/core/range.js';
import { type TextMeasurer } from '../../common/viewModel.js';

test('Hidden lines and single-line coordinate queries do not materialize the full unwrapped document', () => {
	class CountingTextModel extends TextModel {
		lineReads = 0;
		override getLineLength(lineNumber: number): number {
			this.lineReads++;
			return super.getLineLength(lineNumber);
		}
	}
	using model = new CountingTextModel(Array.from({ length: 10_000 }, () => 'shared line').join('\n'));
	using lines = createViewModelLines(model);
	const converter = lines.createCoordinatesConverter();
	model.lineReads = 0;
	assert.equal(converter.getModelLineViewLineCount(5000), 1);
	assert.ok(model.lineReads < 10, 'A coordinate query must not read every source line');
	model.lineReads = 0;
	lines.setHiddenAreas([new Range(1, 1, 4999, 1), new Range(5001, 1, 10_000, 1)]);
	assert.equal(lines.getViewLineCount(), 1);
	assert.equal(lines.getViewLineContent(1), 'shared line');
	assert.deepEqual(converter.convertViewPositionToModelPosition(new Position(1, 1)), new Position(5000, 1));
	assert.equal(converter.getModelLineViewLineCount(1), 1);
	assert.equal(converter.getModelLineViewLineCount(5000), 1);
	assert.ok(model.lineReads < 20, 'Collapsing must only materialize visible rows');
	lines.setHiddenAreas([]);
	assert.equal(lines.getViewLineCount(), 10_000);
});

test('sparse folds stay lazy and overlapping hidden areas share the visible header', () => {
	using model = new TextModel('row\n'.repeat(9999) + 'last');
	using lines = createViewModelLines(model);
	const converter = lines.createCoordinatesConverter();
	let reads = 0;
	const read = model.getLineLength.bind(model);
	model.getLineLength = line => { reads++; return read(line); };
	lines.setHiddenAreas([new Range(7, 1, 10, 1), new Range(3, 1, 8, 1)]);
	assert.equal(lines.getViewLineCount(), 9992);
	assert.deepEqual(converter.convertModelPositionToViewPosition(new Position(9, 2)), new Position(2, 4));
	assert.deepEqual(converter.convertViewPositionToModelPosition(new Position(3, 1)), new Position(11, 1));
	assert.equal(lines.getViewLineContent(9992), 'last');
	assert.ok(reads < 30, 'unwrapped folds should read only requested rows');
});

test('Leading hidden lines map to the start of the first visible line', () => {
	using model = new TextModel('hidden\nalso hidden\nvisible\nlast');
	using lines = createViewModelLines(model);
	lines.setHiddenAreas([new Range(1, 1, 2, 12)]);
	const converter = lines.createCoordinatesConverter();
	assert.deepEqual(lines.projection.lines.map(line => line.logicalLineIndex), [2, 3]);
	assert.deepEqual(converter.convertModelPositionToViewPosition(new Position(1, 4)), new Position(1, 1));
	assert.deepEqual(converter.convertViewPositionToModelPosition(new Position(1, 1)), new Position(3, 1));
	lines.setHiddenAreas([]);
	assert.equal(lines.getViewLineCount(), 4);
});

test('Hidden lines retain a cursor row when the model shrinks to an empty document', () => {
	using model = new TextModel('hidden\nvisible');
	using lines = createViewModelLines(model);
	lines.setHiddenAreas([new Range(1, 1, 1, 7)]);
	model.reset('');
	assert.equal(lines.getViewLineCount(), 1);
	assert.equal(lines.getViewLineContent(1), '');
});

test('Visible visual-line projection removes hidden bodies while preserving wrapped header rows', () => {
	using model = new TextModel('header\ninside\nend\nlast');
	using folding = new EditorFoldingModel(model);
	using hiddenRanges = new EditorHiddenRangeModel(model, folding);
	using projection = createViewModelLines(model, {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 20,
	});

	assert.deepEqual(projection.projection.lines.map(line => ({ logical: line.logicalLineIndex, start: line.startColumn, end: line.endColumn })), [
		{ logical: 0, start: 0, end: 2 },
		{ logical: 0, start: 2, end: 4 },
		{ logical: 0, start: 4, end: 6 },
		{ logical: 1, start: 0, end: 2 },
		{ logical: 1, start: 2, end: 4 },
		{ logical: 1, start: 4, end: 6 },
		{ logical: 2, start: 0, end: 2 },
		{ logical: 2, start: 2, end: 3 },
		{ logical: 3, start: 0, end: 2 },
		{ logical: 3, start: 2, end: 4 },
	]);

	using listener = hiddenRanges.onDidChange(() => projection.setHiddenAreas(hiddenRanges.hiddenRanges));
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 2, collapsed: true }]);
	assert.deepEqual(projection.projection.lines.map(line => line.logicalLineIndex), [0, 0, 0, 3, 3]);
	assert.equal(projection.lineSource.lineCount, 5);
	assert.equal(projection.projection.visualLineIndexAt(new Position((1) + 1, (3) + 1)), 2);
	assert.equal(projection.projection.lineAt(2)?.logicalLineIndex, 0);
	const converter = projection.createCoordinatesConverter();
	assert.deepEqual([1, 2, 3, 4].map(line => converter.getModelLineViewLineCount(line)), [3, 1, 1, 2]);
});

test('Visible visual-line projection refreshes the source before collapsed ranges observe a shrinking model', () => {
	using model = new TextModel('header\ninside\nend');
	using folding = new EditorFoldingModel(model);
	using hiddenRanges = new EditorHiddenRangeModel(model, folding);
	using projection = createViewModelLines(model, {
	});
	using listener = hiddenRanges.onDidChange(() => projection.setHiddenAreas(hiddenRanges.hiddenRanges));
	folding.setRanges([{ startLineIndex: 0, endLineIndex: 2, collapsed: true }]);

	assert.doesNotThrow(() => model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), model.positionAt(model.length)),
		text: 'x',
	}]));
	assert.equal(projection.projection.logicalLineCount, 1);
	assert.equal(projection.projection.lines.length, 1);
	assert.equal(projection.projection.lineAt(0)?.logicalLineIndex, 0);
});

test('View-model lines keep the wrapping projection path when no visibility filter is installed', () => {
	using model = new TextModel('first\nsecond');
	using projection = createViewModelLines(model);

	const initialProjection = projection.projection;
	model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (0) + 1)), text: 'x' }]);
	assert.notEqual(projection.projection, initialProjection);
	assert.equal(projection.projection.visualLineCount, 2);
});

for (const wrapWidth of [20, 200]) {
	test(`Hidden positions resolve to the fold header end at wrap width ${wrapWidth}`, () => {
		using model = new TextModel('header\nx\nlong hidden body\nlast');
		using folding = new EditorFoldingModel(model);
		using hiddenRanges = new EditorHiddenRangeModel(model, folding);
		using lines = createViewModelLines(model, {
			wrapping: EditorLineWrapping.On,
			wrapWidth,
		});
		const converter = lines.createCoordinatesConverter();
		using listener = hiddenRanges.onDidChange(() => lines.setHiddenAreas(hiddenRanges.hiddenRanges));
		folding.setRanges([{ startLineIndex: 0, endLineIndex: 2, collapsed: true }]);
		const headerEnd = converter.convertModelPositionToViewPosition(new Position(1, 7));
		for (const lineNumber of [2, 3]) {
			for (let column = 1; column <= model.getLineMaxColumn(lineNumber); column++) {
				assert.deepEqual(converter.convertModelPositionToViewPosition(new Position(lineNumber, column)), headerEnd);
			}
		}
		folding.setAllCollapsed(false);
		const position = new Position(3, 8);
		assert.deepEqual(converter.convertViewPositionToModelPosition(converter.convertModelPositionToViewPosition(position)), position);
	});
}

class FixedTextMeasurer implements TextMeasurer {
	readonly horizontalPadding = 0;
	readonly contentLeftPadding = 0;

	refresh(): boolean {
		return false;
	}

	measureLineWidth(text: string): number {
		return text.length * 10;
	}
}

function createViewModelLines(model: TextModel, options: ConstructorParameters<typeof ViewModelLinesFromProjectedModel>[4] = {}): ViewModelLinesFromProjectedModel {
	return new ViewModelLinesFromProjectedModel(
		model,
		new DOMLineBreaksComputerFactory(new WeakRef({} as Window), new FixedTextMeasurer()),
		TEST_FONT_INFO,
		4,
		options,
	);
}

const TEST_FONT_INFO = new FontInfo({
	pixelRatio: 1,
	fontFamily: 'monospace',
	fontWeight: 'normal',
	fontSize: 10,
	fontFeatureSettings: 'none',
	fontVariationSettings: 'normal',
	lineHeight: 20,
	letterSpacing: 0,
	isMonospace: true,
	typicalHalfwidthCharacterWidth: 10,
	typicalFullwidthCharacterWidth: 20,
	canUseHalfwidthRightwardsArrow: true,
	spaceWidth: 10,
	middotWidth: 10,
	wsmiddotWidth: 10,
	maxDigitWidth: 10,
}, true);

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());

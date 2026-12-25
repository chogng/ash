import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { EditorLineWrapping, WrappingIndent } from '../../common/config/editorOptions.js';
import { FontInfo } from '../../common/config/fontInfo.js';
import { ViewModelLinesFromModelAsIs, ViewModelLinesFromProjectedModel } from '../../common/viewModel/viewModelLines.js';
import { DOMLineBreaksComputerFactory } from '../../browser/view/domLineBreaksComputer.js';
import { TextModel } from '../../common/model/textModel.js';
import { Position } from '../../common/core/position.js';
import { Range } from '../../common/core/range.js';
import { InjectedTextCursorStops, PositionAffinity } from '../../common/model.js';
import { type TextMeasurer } from '../../common/viewModel.js';
import { LineInjectedText } from '../../common/textModelEvents.js';

test('An inline object replaces a source range only in the view and wraps as a whole', () => {
	using model = new TextModel('Before settings.json (14-15) after');
	model.deltaDecorations([], [{
		range: new Range(1, 8, 1, 29),
		options: { description: 'inline-object', before: { content: '\uFFFC', replaceLength: 21, widthInEm: 12, inlineClassName: 'inline-object' } },
	}]);
	using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.On, wrapWidth: 200 });
	const coordinates = lines.createCoordinatesConverter();
	const start = coordinates.convertModelPositionToViewPosition(new Position(1, 8), PositionAffinity.Left);
	const end = coordinates.convertModelPositionToViewPosition(new Position(1, 29), PositionAffinity.Right);
	assert.equal(start.lineNumber, end.lineNumber);
	assert.equal(end.column - start.column, 1);
	assert.deepEqual(coordinates.convertViewPositionToModelPosition(start), new Position(1, 8));
	assert.deepEqual(coordinates.convertViewPositionToModelPosition(end), new Position(1, 29));
	assert.deepEqual(coordinates.convertViewRangeToModelRange(Range.fromPositions(start)), new Range(1, 8, 1, 8));
	assert.deepEqual(coordinates.convertViewRangeToModelRange(Range.fromPositions(end)), new Range(1, 29, 1, 29));
	assert.deepEqual(coordinates.convertViewRangeToModelRange(Range.fromPositions(start, end)), new Range(1, 8, 1, 29));
	assert.deepEqual(lines.normalizePosition(start, PositionAffinity.Right), start);
	assert.deepEqual(lines.normalizePosition(end, PositionAffinity.Left), end);
	assert.equal(model.getValue(), 'Before settings.json (14-15) after');
	assert.equal(Array.from({ length: lines.getViewLineCount() }, (_, i) => lines.getViewLineContent(i + 1)).join('').replace(/\uFFFC/u, '[file]'), 'Before [file] after');
});

test('A collapsed view range stays outside injected text without selecting its reserved width', () => {
	using model = new TextModel('token ');
	model.deltaDecorations([], [{
		range: new Range(1, 1, 1, 6), options: {
			description: 'inline-reference',
			after: { content: '\uFFFC', widthInEm: 0.5, cursorStops: InjectedTextCursorStops.Right },
		}
	}]);
	using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off, wrapWidth: 100 });
	const coordinates = lines.createCoordinatesConverter();
	const modelEnd = new Position(1, 6);
	const viewEnd = coordinates.convertModelPositionToViewPosition(modelEnd, PositionAffinity.Right);
	assert.deepEqual(viewEnd, new Position(1, 7));
	assert.deepEqual(coordinates.validateViewRange(Range.fromPositions(viewEnd), Range.fromPositions(modelEnd)), Range.fromPositions(viewEnd));
});

test('Rewrapping keeps the caret at the same model position', () => {
	using model = new TextModel('abcdefghijklmnopqrst');
	using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off, wrapWidth: 100 });
	const coordinates = lines.createCoordinatesConverter();
	const position = new Position(1, model.getLineMaxColumn(1));
	const oldViewPosition = coordinates.convertModelPositionToViewPosition(position);
	lines.setWrappingSettings(TEST_FONT_INFO, 'advanced', 10, WrappingIndent.None, 'normal');
	const rewrapped = coordinates.validateViewPosition(oldViewPosition, position);
	assert.ok(rewrapped.lineNumber > oldViewPosition.lineNumber);
	assert.deepEqual(coordinates.convertViewPositionToModelPosition(rewrapped), position);
	const wrapBoundary = new Position(1, 11);
	const endOfFirstRow = coordinates.convertModelPositionToViewPosition(wrapBoundary, PositionAffinity.Left);
	assert.deepEqual(coordinates.validateViewPosition(endOfFirstRow, wrapBoundary), endOfFirstRow);
});

test('Rewrapping keeps both ends of a selection anchor at the same model range', () => {
	using model = new TextModel('abcdefghijklmnopqrst');
	using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off, wrapWidth: 100 });
	const coordinates = lines.createCoordinatesConverter();
	const anchor = new Range(1, 5, 1, 17);
	const oldViewRange = coordinates.convertModelRangeToViewRange(anchor);
	lines.setWrappingSettings(TEST_FONT_INFO, 'advanced', 10, WrappingIndent.None, 'normal');
	const rewrapped = coordinates.validateViewRange(oldViewRange, anchor);
	assert.deepEqual(coordinates.convertViewRangeToModelRange(rewrapped), anchor);
});

test('Measured wrapping uses the remaining width below a full editor column', () => {
	using model = new TextModel('abcdef');
	const measurer = new class extends FixedTextMeasurer {
		override measureLineWidth(text: string): number { return text.length * 9; }
	}();
	using lines = createViewModelLines(model, measurer, { wrapping: EditorLineWrapping.On, wrapWidth: 39 });
	assert.equal(lines.getViewLineContent(1), 'abcd');
	assert.equal(lines.getViewLineContent(2), 'ef');
});

test('DOM wrapping reserves injected control widths instead of measuring their placeholder glyphs', () => {
	using model = new TextModel('abcd');
	const injections = [
		new LineInjectedText(1, 1, 2, { content: '\uFFFC', widthInEm: 2 }, 0),
		new LineInjectedText(1, 1, 4, { content: '\uFFFC', widthInEm: 2 }, 1),
	];
	const computer = createFactory(new FixedTextMeasurer()).createLineBreaksComputer({
		getLineContent: line => model.getLineContent(line),
		getLineInjectedText: () => injections,
	}, TEST_FONT_INFO, 4, 4, WrappingIndent.None, 'normal', false);
	computer.addRequest(1, null);
	const data = computer.finalize()[0]!;
	assert.deepEqual(data.breakOffsets, [3, 6]);
	assert.deepEqual(data.injectionOffsets, [1, 3]);
	assert.equal(model.getValue(), 'abcd');
});

test('DOM wrapping reuses one canvas for a batch of long lines and preserves word boundaries', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = toDisposable(() => dom.window.close());
	let contexts = 0;
	dom.window.HTMLCanvasElement.prototype.getContext = (() => {
		contexts += 1;
		return { font: '', measureText: (text: string) => ({ width: [...text].length * 10 }) };
	}) as unknown as typeof dom.window.HTMLCanvasElement.prototype.getContext;
	using model = new TextModel(`abc defgh\n${'abc '.repeat(250)}`);
	const factory = DOMLineBreaksComputerFactory.create(dom.window as unknown as Window);
	const computer = factory.createLineBreaksComputer({
		getLineContent: line => model.getLineContent(line),
		getLineInjectedText: () => null,
	}, new FontInfo(TEST_FONT_INFO, true), 4, 6, WrappingIndent.None, 'normal', false);
	computer.addRequest(1, null);
	computer.addRequest(2, null);
	const breaks = computer.finalize();
	assert.deepEqual(breaks[0]!.breakOffsets, [4, 9]);
	assert.equal(breaks[1]!.breakOffsets.at(-1), 1000);
	assert.equal(contexts, 1);
});

test('browser visual-line projection wraps at grapheme boundaries and rebuilds after edits', () => {
	using model = new TextModel('ab😀cd\nxyz');
	using projection = createViewModelLines(model, new FixedTextMeasurer(), {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 20,
	});
	let changes = 0;
	using listener = projection.onDidChange(() => changes += 1);

	assert.deepEqual(projection.projection.lines.map(line => ({
		logical: line.logicalLineIndex,
		start: line.startColumn,
		end: line.endColumn,
	})), [
		{ logical: 0, start: 0, end: 2 },
		{ logical: 0, start: 2, end: 5 },
		{ logical: 0, start: 5, end: 6 },
		{ logical: 1, start: 0, end: 2 },
		{ logical: 1, start: 2, end: 3 },
	]);

	model.applyEdits([{
		range: Range.fromPositions(new Position((1) + 1, (0) + 1), new Position((1) + 1, (0) + 1)),
		text: 'qq',
	}]);
	assert.equal(changes, 1);
	assert.equal(projection.projection.visualLineCount, 6);

	projection.setWrapping(EditorLineWrapping.Off);
	assert.equal(projection.projection.visualLineCount, 2);
});

test('browser visual-line projection applies wrapping indent modes to continuation rows', () => {
	using model = new TextModel('  abcdefghijkl');
	const measurer = new FixedTextMeasurer();
	assert.equal(computeWrappedIndent(model, measurer, 110, WrappingIndent.None), 0);
	assert.equal(computeWrappedIndent(model, measurer, 110, WrappingIndent.Same), 20);
	assert.equal(computeWrappedIndent(model, measurer, 110, WrappingIndent.Indent), 40);
	assert.equal(computeWrappedIndent(model, measurer, 110, WrappingIndent.DeepIndent), 80);

	using projection = createViewModelLines(model, measurer, {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 70,
		wrappingIndent: WrappingIndent.Same,
	});
	assert.deepEqual(projection.projection.lines.map(line => ({
		start: line.startColumn,
		end: line.endColumn,
		indent: line.wrappedTextIndentWidth,
	})), [
		{ start: 0, end: 7, indent: undefined },
		{ start: 7, end: 12, indent: 20 },
		{ start: 12, end: 14, indent: 20 },
	]);

	projection.setWrappingIndent(WrappingIndent.Indent);
	assert.deepEqual(projection.projection.lines.map(line => line.endColumn), [7, 10, 13, 14]);
	assert.equal(projection.projection.lines[1]?.wrappedTextIndentWidth, 40);
});

test('DOM soft wrapping prefers word boundaries and honors keepAll for CJK text', () => {
	const fontInfo = new FontInfo({ ...TEST_FONT_INFO, fontFamily: 'sans-serif', isMonospace: false }, true);
	using words = new TextModel('abc defgh');
	using wordLines = new ViewModelLinesFromProjectedModel(words, createFactory(new FixedTextMeasurer()), fontInfo, 4, {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 60,
		wrappingIndent: WrappingIndent.None,
	});
	assert.deepEqual(Array.from({ length: wordLines.getLineCount() }, (_, index) => wordLines.getLineContent(index + 1)), ['abc ', 'defgh']);

	using cjk = new TextModel('a 中文测试');
	using cjkLines = new ViewModelLinesFromProjectedModel(cjk, createFactory(new FixedTextMeasurer()), fontInfo, 4, {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 40,
		wrappingIndent: WrappingIndent.None,
	});
	assert.deepEqual(Array.from({ length: cjkLines.getLineCount() }, (_, index) => cjkLines.getLineContent(index + 1)), ['a 中文', '测试']);
	cjkLines.setWrappingSettings(fontInfo, 'advanced', 4, WrappingIndent.None, 'keepAll');
	assert.deepEqual(Array.from({ length: cjkLines.getLineCount() }, (_, index) => cjkLines.getLineContent(index + 1)), ['a ', '中文测试']);
	cjk.setValue('a 中文测试很多');
	assert.deepEqual(Array.from({ length: cjkLines.getLineCount() }, (_, index) => cjkLines.getLineContent(index + 1)), ['a ', '中文测试', '很多']);
});

test('DOM soft wrapping can fill a line through CJK closing punctuation', () => {
	using model = new TextModel('甲乙丙。丁戊');
	using lines = createViewModelLines(model, new FixedTextMeasurer(), {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 40,
	});
	assert.equal(lines.getLineContent(1), '甲乙丙。');
	assert.equal(lines.getLineContent(2), '丁戊');
});

test('view-model lines expose wrapped cursor rows and convert positions through the same projection', () => {
	using model = new TextModel('abcdef\nxy');
	using lines = createViewModelLines(model, new FixedTextMeasurer(), {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 20,
	});
	const coordinates = lines.createCoordinatesConverter();

	assert.deepEqual(
		Array.from({ length: lines.getLineCount() }, (_, index) => lines.getLineContent(index + 1)),
		['ab', 'cd', 'ef', 'xy'],
	);
	assert.deepEqual(coordinates.convertViewPositionToModelPosition(new Position(2, 2)), new Position(1, 4));
	assert.deepEqual(coordinates.convertModelPositionToViewPosition(new Position(1, 3)), new Position(2, 1));
	assert.deepEqual(coordinates.convertModelPositionToViewPosition(new Position(1, 3), PositionAffinity.Left), new Position(1, 3));
	assert.equal(coordinates.getModelLineViewLineCount(1), 3);
	assert.deepEqual(lines.getViewLinesData(1, 4, [true, false, true, true]).map(line => line?.content ?? null), ['ab', null, 'ef', 'xy']);
});

test('model-as-is view-model lines preserve one view row per model row', () => {
	using model = new TextModel('first\nsecond');
	using lines = new ViewModelLinesFromModelAsIs(model);
	const computer = lines.createLineBreaksComputer();
	computer.addRequest(1, null);
	computer.addRequest(2, null);

	assert.equal(lines.getViewLineCount(), 2);
	assert.equal(lines.getViewLineContent(2), 'second');
	assert.equal(lines.getViewLineData(1).content, 'first');
	assert.deepEqual(computer.finalize(), [null, null]);
	assert.deepEqual(lines.createCoordinatesConverter().convertViewPositionToModelPosition(new Position(2, 3)), new Position(2, 3));
});

test('browser visual-line projection validates its public wrapping inputs', () => {
	using model = new TextModel('text');
	assert.throws(() => createViewModelLines(model, new FixedTextMeasurer(), {
		wrapping: 'invalid' as EditorLineWrapping,
	}), /wrapping mode/);
	assert.throws(() => createViewModelLines(model, new FixedTextMeasurer(), {
		wrapWidth: -1,
	}), /wrap width/);
	assert.throws(() => createViewModelLines(model, new FixedTextMeasurer(), {
		wrappingIndent: 'Same' as unknown as WrappingIndent,
	}), /wrapping indent mode/);
	assert.throws(() => createViewModelLines(model, new FixedTextMeasurer(), {
		initialWrappingMeasurement: { schedule: undefined as never },
	}), /requires a scheduler/);
	assert.throws(() => createViewModelLines(model, new FixedTextMeasurer(), {
		initialWrappingMeasurement: { initialLineCount: 0, schedule: () => toDisposable(() => { }) },
	}), /measurement count/);
});

test('browser visual-line projection measures initial wrapped rows in cancellable idle slices', () => {
	using model = new TextModel('abc\ndefg\nhij');
	const scheduled: (() => void)[] = [];
	const measurer = new CountingTextMeasurer();
	using projection = createViewModelLines(model, measurer, {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 20,
		initialWrappingMeasurement: {
			initialLineCount: 1,
			linesPerSlice: 1,
			schedule: callback => {
				scheduled.push(callback);
				return toDisposable(() => {
					const index = scheduled.indexOf(callback);
					if (index >= 0) scheduled.splice(index, 1);
				});
			},
		},
	});

	assert.equal(projection.complete, false);
	assert.equal(measurer.calls, 3);
	assert.deepEqual(projection.projection.lines.map(line => line.endColumn), [2, 3, 4, 3]);
	const first = scheduled.shift();
	assert.ok(first);
	first();
	assert.equal(projection.complete, false);
	assert.equal(measurer.calls, 7);
	assert.deepEqual(projection.projection.lines.map(line => line.endColumn), [2, 3, 4, 3]);
	const second = scheduled.shift();
	assert.ok(second);
	second();
	assert.equal(projection.complete, true);
	assert.equal(measurer.calls, 10);
	assert.deepEqual(projection.projection.lines.map(line => line.endColumn), [2, 3, 2, 4, 2, 3]);
});

test('browser visual-line projection restarts an incomplete wrapped scan after an edit', () => {
	using model = new TextModel('abc\ndef');
	const scheduled: (() => void)[] = [];
	using projection = createViewModelLines(model, new FixedTextMeasurer(), {
		wrapping: EditorLineWrapping.On,
		wrapWidth: 20,
		initialWrappingMeasurement: {
			initialLineCount: 1,
			linesPerSlice: 1,
			schedule: callback => {
				scheduled.push(callback);
				return toDisposable(() => {
					const index = scheduled.indexOf(callback);
					if (index >= 0) scheduled.splice(index, 1);
				});
			},
		},
	});

	model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (3) + 1)),
		text: 'd',
	}]);
	assert.equal(projection.complete, false);
	assert.deepEqual(projection.projection.lines.map(line => ({ logical: line.logicalLineIndex, end: line.endColumn })), [
		{ logical: 0, end: 2 },
		{ logical: 0, end: 4 },
		{ logical: 1, end: 3 },
	]);
	const complete = scheduled.shift();
	assert.ok(complete);
	complete();
	assert.equal(projection.complete, true);
	assert.equal(projection.projection.visualLineCount, 4);
});

class FixedTextMeasurer implements TextMeasurer {
	readonly horizontalPadding = 0;
	readonly contentLeftPadding = 0;

	refresh(): boolean {
		return false;
	}

	measureLineWidth(text: string): number {
		let width = 0;
		for (const character of text) {
			width = character === '\t'
				? (Math.floor(width / 10 / 4) + 1) * 4 * 10
				: width + 10;
		}
		return width;
	}
}

class CountingTextMeasurer extends FixedTextMeasurer {
	calls = 0;

	override measureLineWidth(text: string): number {
		this.calls += 1;
		return super.measureLineWidth(text);
	}
}

function createViewModelLines(model: TextModel, measurer: TextMeasurer, options: ConstructorParameters<typeof ViewModelLinesFromProjectedModel>[4] = {}): ViewModelLinesFromProjectedModel {
	return new ViewModelLinesFromProjectedModel(model, createFactory(measurer), TEST_FONT_INFO, 4, options);
}

function computeWrappedIndent(model: TextModel, measurer: TextMeasurer, wrapWidth: number, wrappingIndent: WrappingIndent): number {
	const computer = createFactory(measurer).createLineBreaksComputer({
		getLineContent: lineNumber => model.getLineContent(lineNumber),
		getLineInjectedText: () => null,
	}, TEST_FONT_INFO, 4, wrapWidth / TEST_FONT_INFO.typicalHalfwidthCharacterWidth, wrappingIndent, 'normal', false);
	computer.addRequest(1, null);
	return (computer.finalize()[0]?.wrappedTextIndentLength ?? 0) * TEST_FONT_INFO.spaceWidth;
}

function createFactory(measurer: TextMeasurer): DOMLineBreaksComputerFactory {
	return new DOMLineBreaksComputerFactory(new WeakRef({} as Window), measurer);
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

test('unwrapped views keep 100000 lines lazy across content changes and still honor injected text', () => {
	using model = new TextModel(Array.from({ length: 100_000 }, () => 'const value = 1;').join('\n'));
	const getLineContent = model.getLineContent;
	let reads = 0;
	model.getLineContent = line => { reads++; return getLineContent.call(model, line); };
	try {
		using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off });
		assert.equal(reads, 0, 'opening an unwrapped view does not read every line');
		model.applyOperations([{ range: new Range(1, 7, 1, 7), text: 'New' }]);
		assert.ok(reads < 10, `a one-line edit read ${reads} lines`);
		assert.equal(lines.getViewLineCount(), 100_000);
		assert.equal(lines.getViewLineContent(1), 'const Newvalue = 1;');
		assert.equal(lines.getViewLineContent(99_999), 'const value = 1;');
	} finally {
		model.getLineContent = getLineContent;
	}

	using injected = new TextModel('abc');
	injected.deltaDecorations([], [{ range: new Range(1, 2, 1, 2), options: { description: 'unwrapped-injection', after: { content: 'XX' } } }]);
	using lines = createViewModelLines(injected, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off });
	assert.equal(lines.getViewLineContent(1), 'aXXbc', 'injected text keeps the measured path with wrapping off');
});


test('unwrapped 100000-line views measure sparse injected rows without scanning untouched lines', () => {
	using model = new TextModel(Array.from({ length: 100_000 }, () => 'abc').join('\n'));
	model.deltaDecorations([], [
		{ range: new Range(40_000, 2, 40_000, 2), options: { description: 'swatch', after: { content: 'XX' } } },
		{ range: new Range(100_000, 1, 100_000, 1), options: { description: 'tail', before: { content: 'Y' } } },
	]);
	const original = model.getLineContent;
	let reads = 0;
	model.getLineContent = line => { reads++; return original.call(model, line); };
	try {
		using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.Off });
		assert.ok(reads < 10, `sparse injection creation read ${reads} lines`);
		assert.equal(lines.getViewLineCount(), 100_000);
		assert.equal(lines.getViewLineContent(40_000), 'aXXbc');
		assert.equal(lines.getViewLineContent(100_000), 'Yabc');
		const coordinates = lines.createCoordinatesConverter();
		assert.deepEqual(coordinates.convertViewPositionToModelPosition(new Position(40_000, 5)), new Position(40_000, 3));
		reads = 0;
		model.applyOperations([{ range: new Range(1, 1, 1, 1), text: 'new' }]);
		assert.ok(reads < 15, `editing another line read ${reads} lines`);
		assert.equal(lines.getViewLineContent(40_000), 'aXXbc');
		lines.setHiddenAreas([new Range(2, 1, 4, 1)]);
		assert.equal(lines.getViewLineCount(), 99_997);
		assert.equal(lines.getViewLineContent(39_997), 'aXXbc');
		assert.deepEqual(lines.createCoordinatesConverter().convertViewPositionToModelPosition(new Position(39_997, 5)), new Position(40_000, 3));
	} finally { model.getLineContent = original; }
});

test('An early projection read during an edit publishes the new mapping once', () => {
	using model = new TextModel('ab\ncd');
	using early = model.onDidChangeContent(() => lines.ensureCurrent());
	using lines = createViewModelLines(model, new FixedTextMeasurer(), { wrapping: EditorLineWrapping.On, wrapWidth: 20 });
	let changes = 0;
	using listener = lines.onDidChange(() => changes++);
	model.applyOperations([{ range: new Range(1, 1, 1, 1), text: '😀\n' }]);
	assert.equal(lines.projection.modelVersion, model.version);
	assert.equal(changes, 1);
	model.undo();
	assert.equal(changes, 2);
});

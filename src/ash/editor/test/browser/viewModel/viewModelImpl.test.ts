import { registerTestCodeEditorFeatures } from '../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { darkColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { EditorConfiguration } from '../../../browser/config/editorConfiguration.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { createConfigurationServices } from '../config/testConfiguration.js';
import { CursorState } from '../../../common/cursorCommon.js';
import { CursorChangeReason } from '../../../common/cursorEvents.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { Selection } from '../../../common/core/selection.js';
import { ScrollType } from '../../../common/editorCommon.js';
import { createTestLanguageConfigurationService } from '../../common/modes/testLanguageConfigurationService.js';
import { TextModel } from '../../../common/model/textModel.js';
import { MonospaceLineBreaksComputerFactory } from '../../../common/viewModel/monospaceLineBreaksComputer.js';
import { ViewModel } from '../../../common/viewModel/viewModelImpl.js';
import { CursorStateChangedEvent, ModelTokensChangedEvent } from '../../../common/viewModelEventDispatcher.js';
import { ViewEventHandler } from '../../../common/viewEventHandler.js';
import { type ViewCursorStateChangedEvent, type ViewDecorationsChangedEvent, type ViewFlushedEvent, type ViewLanguageConfigurationEvent, type ViewLineMappingChangedEvent, type ViewLinesChangedEvent, type ViewRevealRangeRequestEvent, type ViewTokensChangedEvent } from '../../../common/viewEvents.js';

test('ViewModel selects the configured wrapping strategy and recomputes when it changes', () => {
	const dom = new JSDOM('<body><main></main></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const container = dom.window.document.querySelector('main')!;
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, {
		wordWrap: 'wordWrapColumn', wordWrapColumn: 4, wrappingStrategy: 'simple',
	}, container);
	using languages = createTestLanguageConfigurationService();
	using model = new TextModel('long wrapping paragraph', { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	const calls: string[] = [];
	const tracked = (strategy: string) => ({
		createLineBreaksComputer: (...args: Parameters<typeof factory.createLineBreaksComputer>) => {
			calls.push(strategy);
			return factory.createLineBreaksComputer(...args);
		},
	});
	using viewModel = new ViewModel(1, configuration, model, tracked('advanced'), tracked('simple'),
		() => Disposable.None, languages, theme, { setVisibleLines: () => { } }, { batchChanges: callback => callback() });
	assert.ok(viewModel.getLineCount() > 1);
	assert.ok(calls.length > 0);
	assert.deepEqual([...new Set(calls)], ['simple']);
	calls.length = 0;
	configuration.updateOptions({ wrappingStrategy: 'advanced' });
	assert.ok(calls.length > 0);
	assert.deepEqual([...new Set(calls)], ['advanced']);
	calls.length = 0;
	configuration.updateOptions({ wrappingStrategy: 'simple' });
	assert.ok(calls.length > 0);
	assert.deepEqual([...new Set(calls)], ['simple']);
});

test('viewport wrapping waits for available text width and preserves coordinates through hide and resize', () => {
	const dom = new JSDOM('<body><main></main></body>');
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const container = dom.window.document.querySelector('main')!;
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, {
		dimension: { width: 0, height: 120 },
		wordWrap: 'on', minimap: { enabled: false }, lineNumbers: 'off',
	}, container);
	using languages = createTestLanguageConfigurationService();
	const text = '# Heading 😀\n' + ('Markdown 中文 😀 paragraph '.repeat(6) + '\n').repeat(32);
	using model = new TextModel(text, { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	using viewModel = new ViewModel(1, configuration, model, factory, factory,
		() => Disposable.None, languages, theme, { setVisibleLines: () => { } }, { batchChanges: callback => callback() });
	const selection = new Selection(2, 10, 2, 10);
	viewModel.setSelections('test', [selection], CursorChangeReason.Explicit);
	const assertCoordinates = (): void => {
		for (let row = 1; row <= viewModel.getLineCount(); row++) {
			const line = viewModel.getViewLineData(row);
			assert.equal(viewModel.getLineMinColumn(row), line.minColumn);
			assert.equal(viewModel.getLineMaxColumn(row), line.maxColumn);
			assert.equal(viewModel.getLineLength(row), line.content.length);
		}
		assert.deepEqual(viewModel.getSelection(), selection);
		const position = selection.getPosition();
		const viewPosition = viewModel.coordinatesConverter.convertModelPositionToViewPosition(position);
		assert.deepEqual(viewModel.coordinatesConverter.convertViewPositionToModelPosition(viewPosition), position);
	};
	assert.equal(viewModel.getLineCount(), model.getLineCount());
	assertCoordinates();
	configuration.observeContainer({ width: 180, height: 120 });
	assert.ok(viewModel.getLineCount() > model.getLineCount());
	assertCoordinates();
	configuration.observeContainer({ width: 0, height: 120 });
	assert.equal(viewModel.getLineCount(), model.getLineCount());
	model.pushStackElement();
	model.pushEditOperations(viewModel.getSelections(), [{ range: new Range(3, 1, 3, 1), text: 'edit 😀\n' }], () => null);
	model.pushStackElement();
	assert.equal(viewModel.getLineCount(), model.getLineCount());
	assertCoordinates();
	model.undo();
	assert.equal(model.getValue(), text);
	configuration.observeContainer({ width: 300, height: 120 });
	assert.ok(viewModel.getLineCount() > model.getLineCount());
	assertCoordinates();
});

class CapturedViewEvents extends ViewEventHandler {
	readonly cursorEvents: ViewCursorStateChangedEvent[] = [];
	readonly revealEvents: ViewRevealRangeRequestEvent[] = [];
	readonly decorationsEvents: ViewDecorationsChangedEvent[] = [];
	readonly linesChanged: ViewLinesChangedEvent[] = [];
	readonly flushedEvents: ViewFlushedEvent[] = [];
	readonly languageConfigurationEvents: ViewLanguageConfigurationEvent[] = [];
	readonly lineMappingEvents: ViewLineMappingChangedEvent[] = [];
	readonly tokenEvents: ViewTokensChangedEvent[] = [];

	public override onCursorStateChanged(event: ViewCursorStateChangedEvent): boolean {
		this.cursorEvents.push(event);
		return false;
	}

	public override onRevealRangeRequest(event: ViewRevealRangeRequestEvent): boolean {
		this.revealEvents.push(event);
		return false;
	}

	public override onDecorationsChanged(event: ViewDecorationsChangedEvent): boolean {
		this.decorationsEvents.push(event);
		return false;
	}

	public override onFlushed(event: ViewFlushedEvent): boolean {
		this.flushedEvents.push(event);
		return false;
	}

	public override onLanguageConfigurationChanged(event: ViewLanguageConfigurationEvent): boolean {
		this.languageConfigurationEvents.push(event);
		return false;
	}

	public override onLinesChanged(event: ViewLinesChangedEvent): boolean {
		this.linesChanged.push(event);
		return false;
	}

	public override onLineMappingChanged(event: ViewLineMappingChangedEvent): boolean {
		this.lineMappingEvents.push(event);
		return false;
	}

	public override onTokensChanged(event: ViewTokensChangedEvent): boolean {
		this.tokenEvents.push(event);
		return false;
	}
}

test('minimap configuration follows visible lines through folding, wrapping, tab changes, and edits', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector('main')!;
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, {
		dimension: { width: 400, height: 120 },
		lineHeight: 20,
		padding: { top: 0, bottom: 0 },
		scrollBeyondLastLine: false,
		minimap: { enabled: true, size: 'fill' },
	}, container);
	using languages = createTestLanguageConfigurationService();
	using model = new TextModel(Array.from({ length: 60 }, () => 'abcd').join('\n'), { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	using viewModel = new ViewModel(
		1,
		configuration,
		model,
		factory,
		factory,
		() => Disposable.None,
		languages,
		theme,
		{ setVisibleLines: () => { } },
		{ batchChanges: callback => callback() },
	);
	const states: Array<{ lines: number; height: number; sampling: boolean; }> = [];
	const read = (): void => {
		const minimap = configuration.options.get(EditorOption.layoutInfo).minimap;
		states.push({ lines: viewModel.getLineCount(), height: minimap.minimapLineHeight, sampling: minimap.minimapIsSampling });
	};
	read();
	viewModel.setHiddenAreas([new Range(2, 1, 59, 5)]);
	read();
	viewModel.setHiddenAreas([]);
	read();
	configuration.updateOptions({ wordWrap: 'wordWrapColumn', wordWrapColumn: 1, wrappingIndent: 'none' });
	read();
	configuration.updateOptions({ wordWrapColumn: 4 });
	model.setValue(Array.from({ length: 60 }, () => '\tx').join('\n'));
	model.updateOptions({ tabSize: 1 });
	read();
	model.updateOptions({ tabSize: 4 });
	read();
	model.setValue('short');
	read();
	assert.deepEqual(states, [
		{ lines: 60, height: 2, sampling: false },
		{ lines: 2, height: 20, sampling: false },
		{ lines: 60, height: 2, sampling: false },
		{ lines: 240, height: 1, sampling: true },
		{ lines: 60, height: 2, sampling: false },
		{ lines: 120, height: 1, sampling: false },
		{ lines: 2, height: 20, sampling: false },
	]);
});

test('ViewModel owns line projection, cursor, layout, and visible-line publication', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector('main')!;
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, {
		dimension: { width: 200, height: 40 },
		lineHeight: 20,
	}, container);
	using languages = createTestLanguageConfigurationService();
	using model = new TextModel('one\ntwo\nthree', { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	const visible: Array<{ startLineNumber: number; endLineNumber: number; }> = [];
	using viewModel = new ViewModel(
		1,
		configuration,
		model,
		factory,
		factory,
		callback => {
			queueMicrotask(callback);
			return Disposable.None;
		},
		languages,
		theme,
		{ setVisibleLines: ranges => visible.push(...ranges) },
		{ batchChanges: callback => callback() },
	);
	const height = () => viewModel.viewLayout.getLineHeightForLineNumber(2);
	const range = new Range(2, 1, 2, 2);
	const options = { description: 'double height', lineHeight: 2 };
	const foreign = model.deltaDecorations([], [{ range, options }], 2);
	assert.equal(height(), 20);
	const shared = model.deltaDecorations([], [{ range, options }]);
	assert.equal(height(), 40);
	configuration.updateOptions({ lineHeight: 24 });
	assert.equal(height(), 48);
	configuration.updateOptions({ allowVariableLineHeights: false });
	assert.equal(height(), 24);
	configuration.updateOptions({ allowVariableLineHeights: true, lineHeight: 20, wordWrap: 'wordWrapColumn', wordWrapColumn: 1 });
	const wrapped = viewModel.coordinatesConverter.getModelLineViewLineCount(2);
	const first = viewModel.coordinatesConverter.getViewLineNumberOfModelPosition(2, 1);
	assert.ok(wrapped > 1);
	for (let offset = 0; offset < wrapped; offset++) assert.equal(viewModel.viewLayout.getLineHeightForLineNumber(first + offset), 40);
	viewModel.setHiddenAreas([range]);
	assert.equal(viewModel.viewLayout.getLineHeightForLineNumber(first - 1), 20);
	viewModel.setHiddenAreas([]);
	configuration.updateOptions({ wordWrap: 'off' });
	assert.equal(height(), 40);
	model.deltaDecorations(foreign, [], 2);
	model.deltaDecorations(shared, []);
	assert.equal(height(), 20);
	using captured = new CapturedViewEvents();
	viewModel.addViewEventHandler(captured);
	using detachCaptured = toDisposable(() => viewModel.removeViewEventHandler(captured));
	const outgoingCursorSources: string[] = [];
	let outgoingTokenChanges = 0;
	using outgoingListener = viewModel.onEvent(event => {
		if (event instanceof CursorStateChangedEvent) outgoingCursorSources.push(event.source);
		if (event instanceof ModelTokensChangedEvent) outgoingTokenChanges += 1;
	});

	assert.equal(viewModel.getLineCount(), 3);
	assert.equal(viewModel.viewLayout.getScrollHeight(), 60);
	assert.deepEqual(viewModel.getPrimaryCursorState().modelState.position, new Position(1, 1));

	viewModel.setCursorStates('test', CursorChangeReason.Explicit, [CursorState.fromModelSelection(new Selection(3, 2, 3, 2))]);
	assert.deepEqual(viewModel.getPrimaryCursorState().modelState.position, new Position(3, 2));
	assert.deepEqual(outgoingCursorSources, ['test']);
	assert.equal(captured.cursorEvents.length, 1);
	const columnSelection = { isReal: true, fromViewLineNumber: 1, fromViewVisualColumn: 2, toViewLineNumber: 3, toViewVisualColumn: 4 };
	viewModel.setCursorColumnSelectData(columnSelection);
	assert.deepEqual(viewModel.getCursorColumnSelectData(), columnSelection);
	const cursorState = viewModel.saveCursorState();
	viewModel.setSelections('test', [new Selection(1, 2, 1, 2)], CursorChangeReason.Explicit);
	assert.equal(viewModel.getCursorColumnSelectData().isReal, false);
	viewModel.restoreCursorState(cursorState);
	assert.deepEqual(viewModel.getSelection(), new Selection(3, 2, 3, 2));
	assert.deepEqual(viewModel.getSelections(), [new Selection(3, 2, 3, 2)]);
	assert.equal(captured.revealEvents.at(-1)?.scrollType, ScrollType.Immediate);

	const initialCursorConfiguration = viewModel.cursorConfig;
	configuration.updateOptions({ readOnly: true });
	assert.notStrictEqual(viewModel.cursorConfig, initialCursorConfiguration);
	assert.equal(viewModel.cursorConfig.readOnly, true);

	model.updateOptions({ tabSize: 8 });
	assert.equal(captured.flushedEvents.length, 1);
	// Wrapping invalidates decorations once; injection reads keep the bracket index lazy.
	assert.equal(captured.decorationsEvents.length, 1);
	assert.equal(captured.lineMappingEvents.length, 1);
	using languageConfiguration = languages.register('plaintext', { comments: { lineComment: '//' } });
	assert.equal(captured.languageConfigurationEvents.length, 1);
	model.tokenization.setSemanticTokens(null, false);
	assert.deepEqual(captured.tokenEvents.at(-1)?.ranges, [{ fromLineNumber: 1, toLineNumber: 3 }]);
	assert.equal(outgoingTokenChanges, 1);

	viewModel.viewLayout.setScrollPosition({ scrollTop: 20 }, ScrollType.Immediate);
	const viewState = viewModel.saveState();
	assert.deepEqual(viewModel.reduceRestoreState(viewState), { scrollLeft: 0, scrollTop: 20 });

	viewModel.setHiddenAreas([new Range(2, 1, 2, 1)]);
	assert.equal(viewModel.getLineCount(), 2);
	assert.equal(viewModel.getLineContent(2), 'three');
	assert.deepEqual(viewModel.getVisibleRanges(), [new Range(1, 1, 1, 4), new Range(3, 1, 3, 6)]);
	model.applyEdits([{
		range: Range.fromPositions(new Position(1, 4)),
		text: '!',
	}]);
	assert.equal(viewModel.getLineContent(1), 'one!');
	viewModel.visibleLinesStabilized();
	assert.deepEqual(visible.slice(-2).map(({ startLineNumber, endLineNumber }) => ({ startLineNumber, endLineNumber })), [
		{ startLineNumber: 1, endLineNumber: 1 },
		{ startLineNumber: 3, endLineNumber: 3 },
	]);
});

test('ViewModel invalidates only the edited row while the line mapping stays unchanged', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector('main')!;
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, { dimension: { width: 200, height: 40 } }, container);
	using languages = createTestLanguageConfigurationService();
	using model = new TextModel('one\ntwo', { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	using viewModel = new ViewModel(
		1,
		configuration,
		model,
		factory,
		factory,
		() => Disposable.None,
		languages,
		theme,
		{ setVisibleLines: () => { } },
		{ batchChanges: callback => callback() },
	);
	using captured = new CapturedViewEvents();
	viewModel.addViewEventHandler(captured);
	using detachCaptured = toDisposable(() => viewModel.removeViewEventHandler(captured));
	model.applyEdits([{ range: new Range(2, 4, 2, 4), text: '!' }]);
	assert.equal(viewModel.getLineContent(2), 'two!');
	assert.deepEqual(captured.linesChanged.map(e => [e.fromLineNumber, e.count]), [[2, 1]]);
	assert.equal(captured.lineMappingEvents.length, 0);
	assert.equal(captured.flushedEvents.length, 0);
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: '\n' }]);
	assert.equal(viewModel.getLineContent(3), 'two!');
	assert.equal(captured.flushedEvents.length, 1);
	assert.equal(captured.linesChanged.length, 1);
	configuration.updateOptions({ wordWrap: 'wordWrapColumn', wordWrapColumn: 2 });
	model.applyEdits([{ range: new Range(2, 1, 2, 1), text: 'long' }]);
	assert.equal(captured.flushedEvents.length, 2);
	assert.equal(captured.linesChanged.length, 1);
});

test('ViewModel preserves cursor markers across structural edits and resets them only on model replacement', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector('main')!;
	using cleanup = toDisposable(() => dom.window.close());
	using resources = new DisposableStore();
	const services = createConfigurationServices(resources, container);
	using configuration = services.createInstance(EditorConfiguration, false, MenuId.EditorContext, { dimension: { width: 200, height: 40 } }, container);
	using languages = createTestLanguageConfigurationService();
	using model = new TextModel('one\ntwo', { languageConfigurationService: languages });
	using theme = new TestThemeService(darkColorTheme);
	const factory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	using viewModel = new ViewModel(
		1,
		configuration,
		model,
		factory,
		factory,
		() => Disposable.None,
		languages,
		theme,
		{ setVisibleLines: () => { } },
		{ batchChanges: callback => callback() },
	);
	using captured = new CapturedViewEvents();
	viewModel.addViewEventHandler(captured);
	using detachCaptured = toDisposable(() => viewModel.removeViewEventHandler(captured));
	const outgoing: CursorStateChangedEvent[] = [];
	using listener = viewModel.onEvent(event => {
		if (event instanceof CursorStateChangedEvent) outgoing.push(event);
	});
	viewModel.setSelections('test', [new Selection(1, 2, 1, 2), new Selection(2, 2, 2, 2)], CursorChangeReason.Explicit);
	outgoing.length = 0;
	captured.cursorEvents.length = 0;

	model.pushStackElement();
	model.pushEditOperations(viewModel.getSelections(), [{ range: new Range(2, 4, 2, 4), text: '\n' }], () => null);
	model.pushStackElement();
	assert.deepEqual(viewModel.getSelections(), [new Selection(1, 2, 1, 2), new Selection(2, 2, 2, 2)]);
	assert.equal(viewModel.getLineCount(), 3);
	assert.equal(outgoing.some(event => event.reason === CursorChangeReason.ContentFlush), false);
	model.undo();
	assert.deepEqual(viewModel.getSelections(), [new Selection(1, 2, 1, 2), new Selection(2, 2, 2, 2)]);
	assert.equal(viewModel.getLineCount(), 2);
	model.redo();
	assert.deepEqual(viewModel.getSelections(), [new Selection(1, 2, 1, 2), new Selection(2, 2, 2, 2)]);
	assert.equal(viewModel.getLineCount(), 3);
	outgoing.length = 0;
	captured.cursorEvents.length = 0;

	model.setValue('reset');

	assert.deepEqual({
		selections: viewModel.getSelections(),
		flushViewReasons: captured.cursorEvents.map(event => event.reason).filter(reason => reason === CursorChangeReason.ContentFlush),
		outgoingReasons: outgoing.map(event => event.reason),
	}, {
		selections: [new Selection(1, 1, 1, 1)],
		flushViewReasons: [CursorChangeReason.ContentFlush],
		outgoingReasons: [CursorChangeReason.ContentFlush],
	});
});

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());

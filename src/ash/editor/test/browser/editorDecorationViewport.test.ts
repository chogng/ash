import { registerTestCodeEditorFeatures } from '../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import './testEditorDom.js';
import { browserEnvironment } from './testEditorDom.js';
import { editorCursorForeground } from '../../common/core/editorColorRegistry.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { TextDecorationCollection } from '../../common/model/decorationCollection.js';
import { LanguageDiagnosticDecorationBridge } from '../../contrib/gotoError/common/diagnosticDecorations.js';
import { LanguageResultAcceptance, createLanguageDiagnosticStore } from '../../common/model/languageResultStore.js';
import { LanguageDiagnosticSeverity } from '../../common/languages.js';
import { Position } from '../../common/core/position.js';
import { Range } from '../../common/core/range.js';
import { TextModel } from '../../common/model/textModel.js';
import { GlyphMarginLane, MinimapPosition, OverviewRulerLane, TrackedRangeStickiness } from '../../common/model.js';
import { themeColorFromId } from '../../../base/common/themables.js';
import { darkColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { errorForeground, warningForeground } from '../../../platform/theme/common/colors/baseColors.js';
import { diffInsertedLineMarker } from '../../../platform/theme/common/colors/editorColors.js';
import { type TextMeasurer } from '../../common/viewModel.js';

const { EditorTextDirection } = await import(
	'../../browser/view.js'
);
const { TestView: View } = await import('./viewModel/testViewModel.js');
const { EditorLineWrapping } = await import(
	'../../common/config/editorOptions.js'
);

test('Viewport decoration queries are shared across line rendering data', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new DecorationQueryModel(Array.from({ length: 60 }, (_, index) => `row ${index}`).join('\n'));
		model.deltaDecorations([], Array.from({ length: 60 }, (_, index) => ({
			range: new Range(index + 1, 1, index + 1, 4),
			options: { description: 'inline sample', inlineClassName: 'viewport-inline' },
		})));
		using view = new View({ container: requiredElement(dom.window.document, 'main'), model, minimap: { enabled: false }, textMeasurer: new FixedTextMeasurer() });
		view.layout({ width: 300, height: 200 });
		const range = new Range(6, 1, 25, model.getLineMaxColumn(25));
		model.decorationQueries.length = 0;
		for (let line = 6; line <= 25; line++) {
			const data = view.testViewModel.getViewportViewLineRenderingData(range, line);
			assert.deepEqual(data.inlineDecorations.map(decoration => ({ range: decoration.range, className: decoration.inlineClassName })), [{
				range: new Range(line, 1, line, 4), className: 'viewport-inline',
			}]);
		}
		assert.equal(model.decorationQueries.length, 1);
	} finally {
		dom.window.close();
	}
});

test('overlapping scrolls share a model query and a changed decoration invalidates the window', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new DecorationQueryModel('row\n'.repeat(300));
		using view = new View({ container: requiredElement(dom.window.document, 'main'), model, minimap: { enabled: false }, textMeasurer: new FixedTextMeasurer() });
		const ids = model.deltaDecorations([], Array.from({ length: 300 }, (_, i) => ({
			range: new Range(i + 1, 1, i + 1, 3), options: { description: 'scroll', inlineClassName: 'scroll-match' },
		})));
		model.decorationQueries.length = 0;
		for (let line = 40; line < 160; line++) {
			const viewport = new Range(line, 1, line + 59, 4);
			assert.deepEqual(view.testViewModel.getDecorationsInViewport(viewport).map(item => item.range.startLineNumber),
				Array.from({ length: 60 }, (_, i) => line + i));
		}
		assert.ok(model.decorationQueries.length <= 3);
		model.deltaDecorations(ids, []);
		assert.deepEqual(view.testViewModel.getDecorationsInViewport(new Range(160, 1, 219, 4)), []);
	} finally { dom.window.close(); }
});

test('Scrolling recycles overlay rows without carrying decorations or line numbers to another line', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new TextModel('one\ntwo\nthree\nfour\n' + 'next\n'.repeat(40));
		model.deltaDecorations([], [{
			range: new Range(1, 1, 1, 3),
			options: { description: 'first row', isWholeLine: true, className: 'first-only' },
		}]);
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model, lineHeight: 20,
			minimap: { enabled: false }, textMeasurer: new FixedTextMeasurer(),
		});
		view.layout({ width: 300, height: 80 });
		const root = view.domNode.domNode;
		const rows = () => [...root.querySelectorAll<HTMLElement>('.margin-view-overlays > .view-overlay-line')];
		const scroll = (top: number) => {
			view.scrollTo({ left: 0, top });
			view.render(true, false);
			const visible = rows();
			for (const [offset, row] of visible.entries()) {
				assert.equal(Number(row.dataset.lineIndex), Number(visible[0]!.dataset.lineIndex) + offset);
				assert.equal(requiredElement(row, '.line-numbers').textContent, String(Number(row.dataset.lineIndex) + 1));
			}
		};
		scroll(0);
		const initial = rows();
		assert.ok(initial.length >= 3);
		assert.ok(root.querySelector('.first-only'));
		scroll(20);
		assert.equal(rows()[0], initial[1]);
		assert.equal(root.querySelector('.first-only'), null);
		scroll(400);
		assert.ok(rows().some(row => initial.includes(row)));
		assert.equal(root.querySelector('.first-only'), null);
		const first = rows()[0]!;
		const number = requiredElement(first, '.line-numbers').firstChild;
		scroll(420);
		assert.equal(rows().at(-1), first);
		assert.equal(requiredElement(first, '.line-numbers').firstChild, number);
		scroll(400);
		assert.equal(rows()[0], first);
		scroll(0);
		assert.equal(root.querySelectorAll('[data-line-index="0"] .first-only').length, 1);
	} finally {
		dom.window.close();
	}
});

test('Scroll batches keep overlapping rows attached and only reuse detached guide rows', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new TextModel(Array.from({ length: 60 }, (_, i) => '        row ' + i).join('\n'));
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model, lineHeight: 20,
			minimap: { enabled: false }, textMeasurer: new FixedTextMeasurer(),
			guides: { indentation: true, highlightActiveIndentation: false, bracketPairs: false },
		});
		view.layout({ width: 300, height: 120 });
		const root = view.domNode.domNode;
		const text = requiredElement<HTMLElement>(root, '.view-lines');
		const guides = requiredElement<HTMLElement>(root, '.view-overlays');
		const observer = new dom.window.MutationObserver(() => { });
		observer.observe(text, { childList: true });
		const scroll = (top: number) => {
			const before = new Map([...text.children].map(row => [row.getAttribute('data-line-index'), row]));
			view.scrollTo({ left: 0, top });
			view.render(true, false);
			const inserts = observer.takeRecords().filter(m => m.addedNodes.length);
			assert.equal(inserts.length, 1);
			assert.ok(inserts[0]!.addedNodes.length > 1);
			assert.equal(guides.children.length, text.children.length);
			for (const [offset, row] of [...text.children].entries()) {
				const index = row.getAttribute('data-line-index')!;
				assert.equal(guides.children[offset]!.getAttribute('data-line-index'), index);
				assert.equal(row.textContent, '        row ' + index);
				if (before.has(index)) assert.equal(row, before.get(index));
			}
		};
		scroll(200);
		const leaving = [...guides.children].slice(0, 2);
		const children = leaving.map(row => requiredElement(row, '.stanza-editor-indent-guide'));
		scroll(240);
		assert.ok(leaving.every(row => !row.isConnected));
		scroll(200);
		assert.ok(children.every(guide => guides.contains(guide)));
		scroll(800);
		scroll(0);
		observer.disconnect();
	} finally {
		dom.window.close();
	}
});

test('Viewport text rendering keeps decoration queries bounded after an update', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new DecorationQueryModel(Array.from({ length: 200 }, (_, index) => `row ${index}`).join('\n'));
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model, glyphMargin: false,
			minimap: { enabled: false }, lineHeight: 20, textMeasurer: new FixedTextMeasurer(),
		});
		view.layout({ width: 300, height: 720 });
		view.render(true, false);
		model.deltaDecorations([], Array.from({ length: 200 }, (_, index) => ({
			range: new Range(index + 1, 1, index + 1, 4),
			options: { description: 'inline sample', inlineClassName: 'viewport-inline' },
		})));
		model.decorationQueries.length = 0;
		view.render(true, false);
		assert.ok(view.domNode.domNode.querySelectorAll('.viewport-inline').length > 25);
		assert.ok(model.decorationQueries.length <= 8, `Expected bounded viewport queries, got ${model.decorationQueries.length}`);
	} finally {
		dom.window.close();
	}
});

test('Viewport decoration data refreshes after filtering, edits and wrapping changes', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new TextModel('abcdefghij\nsecond');
		const range = new Range(1, 1, 2, model.getLineMaxColumn(2));
		const [id] = model.deltaDecorations([], [{
			range: new Range(1, 2, 1, 5),
			options: { description: 'validation', className: 'squiggly-error', inlineClassName: 'viewport-inline' },
		}]);
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model, minimap: { enabled: false },
			renderValidationDecorations: 'on', textMeasurer: new FixedTextMeasurer(),
		});
		view.layout({ width: 300, height: 100 });
		const read = () => view.testViewModel.getViewportViewLineRenderingData(range, 1).inlineDecorations;
		assert.equal(read().length, 1);
		view.testConfiguration.updateOptions({ renderValidationDecorations: 'off' });
		assert.deepEqual(read(), []);
		view.testConfiguration.updateOptions({ renderValidationDecorations: 'editable', readOnly: true });
		assert.deepEqual(read(), []);
		view.testConfiguration.updateOptions({ readOnly: false });
		assert.equal(read().length, 1);
		model.deltaDecorations([id], [{
			range: new Range(1, 6, 1, 9), options: { description: 'moved', inlineClassName: 'viewport-moved' },
		}]);
		assert.deepEqual(read().map(decoration => decoration.range), [new Range(1, 6, 1, 9)]);
		model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'X\n' }]);
		assert.deepEqual(read(), []);
		assert.deepEqual(view.testViewModel.getViewportViewLineRenderingData(range, 2).inlineDecorations.map(decoration => decoration.range), [new Range(2, 6, 2, 9)]);
		view.testConfiguration.updateOptions({ wordWrap: 'on' });
		view.layout({ width: 70, height: 200 });
		const wrappedRange = new Range(1, 1, view.testViewModel.getLineCount(), view.testViewModel.getLineMaxColumn(view.testViewModel.getLineCount()));
		const batched = Array.from({ length: wrappedRange.endLineNumber }, (_, index) => view.testViewModel.getViewportViewLineRenderingData(wrappedRange, index + 1).inlineDecorations);
		const standalone = Array.from({ length: wrappedRange.endLineNumber }, (_, index) => view.testViewModel.getViewLineRenderingData(index + 1).inlineDecorations);
		assert.deepEqual(batched, standalone);
	} finally {
		dom.window.close();
	}
});

test('Viewport decoration data refreshes when variable font support changes', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		using model = new TextModel('font sample');
		model.deltaDecorations([], [{
			range: new Range(1, 1, 1, 5),
			options: { description: 'variable font', inlineClassName: 'viewport-font', affectsFont: true },
		}]);
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model, minimap: { enabled: false },
			allowVariableFonts: true, textMeasurer: new FixedTextMeasurer(),
		});
		const range = new Range(1, 1, 1, model.getLineMaxColumn(1));
		const read = () => view.testViewModel.getViewportViewLineRenderingData(range, 1);
		assert.equal(read().hasVariableFonts, true);
		assert.equal(read().inlineDecorations.length, 1);
		view.testConfiguration.updateOptions({ allowVariableFonts: false });
		assert.equal(read().hasVariableFonts, false);
		assert.deepEqual(read().inlineDecorations, []);
		view.testConfiguration.updateOptions({ allowVariableFonts: true });
		assert.equal(read().hasVariableFonts, true);
		assert.equal(read().inlineDecorations.length, 1);
	} finally {
		dom.window.close();
	}
});

test('Model decorations project, update, and follow tracked ranges', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	recordCanvasPaint(dom);
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('abcd\nefgh\nij');
	using matches = new TextDecorationCollection<string>(model);
	using diagnostics = new TextDecorationCollection<'error' | 'warning'>(model);
	matches.add({
		range: Range.fromPositions(new Position((0) + 1, (1) + 1), new Position((1) + 1, (2) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: { description: 'find match', className: 'findMatch' },
		metadata: 'match',
	});
	const diagnosticId = diagnostics.add({
		range: Range.fromPositions(new Position((2) + 1, (0) + 1), new Position((2) + 1, (2) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: {
			description: 'marker decoration',
			className: 'squiggly-error',
			overviewRuler: { color: themeColorFromId(errorForeground), position: OverviewRulerLane.Right },
			minimap: { color: themeColorFromId(errorForeground), position: MinimapPosition.Inline },
		},
		metadata: 'error',
	});
	const viewport = new View({
		container,
		model,
		glyphMargin: false,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
	});
	viewport.layout({ width: 300, height: 60 });
	viewport.render(true, false);
	viewport.scrollTo({ left: 0, top: 0 });

	assert.deepEqual(decorationElements(viewport.domNode.domNode).map(element => ({
		className: decorationClassName(element),
		lineIndex: element.parentElement?.dataset.lineIndex,
	})), [{
		className: 'findMatch',
		lineIndex: '0',
	}, {
		className: 'findMatch',
		lineIndex: '1',
	}, {
		className: 'squiggly-error',
		lineIndex: '2',
	}]);

	diagnostics.update(diagnosticId, {
		range: Range.fromPositions(new Position((1) + 1, (1) + 1), new Position((1) + 1, (3) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: {
			description: 'marker decoration',
			className: 'squiggly-warning',
			overviewRuler: { color: themeColorFromId(warningForeground), position: OverviewRulerLane.Right },
			minimap: { color: themeColorFromId(warningForeground), position: MinimapPosition.Inline },
		},
		metadata: 'warning',
	});
	viewport.render(true, false);
	const warning = requiredElement<HTMLElement>(viewport.domNode.domNode, '.cdr.squiggly-warning');
	assert.equal(warning.parentElement?.dataset.lineIndex, '1');

	model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1)),
		text: 'X\n',
	}]);
	viewport.render(true, false);

	const trackedMatch = decorationElements(viewport.domNode.domNode).filter(element => element.classList.contains('findMatch'));
	assert.deepEqual(
		trackedMatch.map(
			element => element.parentElement?.dataset.lineIndex,
		),
		['1', '2'],
	);
	assert.deepEqual(matches.decorations.map(decoration => [decoration.range.startLineNumber, decoration.range.endLineNumber]), [[2, 3]]);
	viewport.dispose();
	assert.equal(matches.size, 1);
	assert.equal(diagnostics.size, 1);

	dom.window.close();
});

test('Model glyph margin decorations use standard lanes and z-index ownership', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('first\nsecond');
	using viewport = new View({ container, model, glyphMargin: true, lineHeight: 20, textMeasurer: new FixedTextMeasurer() });
	viewport.layout({ width: 240, height: 40 });
	viewport.render(true, false);
	const [lower, higher] = model.deltaDecorations([], [{
		range: new Range(1, 1, 1, 1),
		options: { description: 'lower glyph', glyphMarginClassName: 'test-glyph-lower', glyphMargin: { position: GlyphMarginLane.Center }, zIndex: 1 },
	}, {
		range: new Range(1, 1, 1, 1),
		options: { description: 'higher glyph', glyphMarginClassName: 'test-glyph-higher', glyphMargin: { position: GlyphMarginLane.Center }, zIndex: 2 },
	}]);
	viewport.render(true, true);

	assert.equal(viewport.domNode.domNode.querySelector('.test-glyph-lower'), null);
	const rendered = requiredElement<HTMLElement>(viewport.domNode.domNode, '.test-glyph-higher');
	assert.equal(rendered.getAttribute('aria-hidden'), 'true');
	assert.equal(rendered.style.top, '0px');
	model.deltaDecorations([lower, higher], []);
	viewport.render(true, true);
	assert.equal(viewport.domNode.domNode.querySelector('.test-glyph-higher'), null);
	dom.window.close();
});

test('Line and block decoration parts project standard model options', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('first\nsecond\nthird');
	using decorations = new TextDecorationCollection<'lines' | 'block'>(model);
	decorations.add({
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((2) + 1, (0) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: {
			description: 'test line decoration',
			linesDecorationsClassName: 'stanza-test-line-marker',
			firstLineDecorationClassName: 'stanza-test-first-line-marker',
			linesDecorationsTooltip: 'line marker',
		},
		metadata: 'lines',
	});
	decorations.add({
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((2) + 1, (1) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: {
			description: 'test block decoration',
			blockClassName: 'stanza-test-block',
			blockPadding: [1, 2, 3, 4],
		},
		metadata: 'block',
	});
	using viewport = new View({
		container,
		model,
		glyphMargin: false,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
	});
	viewport.layout({ width: 200, height: 60 });
	viewport.render(true, false);

	const firstLine = requiredElement<HTMLElement>(viewport.domNode.domNode, '.margin-view-overlays .view-overlay-line[data-line-index="0"]');
	const secondLine = requiredElement<HTMLElement>(viewport.domNode.domNode, '.margin-view-overlays .view-overlay-line[data-line-index="1"]');
	const thirdLine = requiredElement<HTMLElement>(viewport.domNode.domNode, '.margin-view-overlays .view-overlay-line[data-line-index="2"]');
	const lineMarker = requiredElement<HTMLElement>(firstLine, '.stanza-test-line-marker');
	const firstLineMarker = requiredElement<HTMLElement>(firstLine, '.stanza-test-first-line-marker');
	const secondMarker = requiredElement<HTMLElement>(secondLine, '.stanza-editor-line-decoration');
	assert.equal(lineMarker.title, 'line marker');
	assert.equal(firstLineMarker.title, 'line marker');
	assert.equal(lineMarker.style.width.length > 0, true);
	assert.equal(secondMarker.classList.contains('stanza-test-line-marker'), true);
	assert.equal(secondMarker.classList.contains('stanza-test-first-line-marker'), false);
	assert.equal(requiredElement<HTMLElement>(thirdLine, '.stanza-test-line-marker').title, 'line marker');

	const block = requiredElement<HTMLElement>(viewport.domNode.domNode, '.stanza-editor-block-decoration');
	const blockContainer = requiredElement<HTMLElement>(viewport.domNode.domNode, '.stanza-editor-block-decorations');
	assert.equal(blockContainer.getAttribute('role'), 'presentation');
	assert.equal(blockContainer.getAttribute('aria-hidden'), 'true');
	assert.equal(block.classList.contains('stanza-test-block'), true);
	const layoutInfo = viewport.getLayoutInfo();
	assert.equal(block.style.left, `${layoutInfo.contentLeft - 4}px`);
	assert.equal(block.style.width, `${layoutInfo.contentWidth - layoutInfo.verticalScrollbarWidth + 6}px`);
	assert.equal(block.style.top, '-1px');
	assert.equal(block.style.height, '64px');

	viewport.layout({ width: 240, height: 60 });
	viewport.render(true, false);
	const resizedBlock = requiredElement<HTMLElement>(viewport.domNode.domNode, '.stanza-editor-block-decoration');
	assert.strictEqual(resizedBlock, block);
	const resizedLayoutInfo = viewport.getLayoutInfo();
	assert.equal(resizedBlock.style.width, `${resizedLayoutInfo.contentWidth - resizedLayoutInfo.verticalScrollbarWidth + 6}px`);
	dom.window.close();
});

test('minimap coalesces same-size edits and cancels pending paint on disposal', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		let paints = 0;
		recordCanvasPaint(dom, () => paints++);
		using model = new TextModel('same\nnext');
		using view = new View({
			container: requiredElement(dom.window.document, 'main'), model,
			lineHeight: 20, textMeasurer: new FixedTextMeasurer(),
		});
		view.layout({ width: 300, height: 80 });
		view.render(true, true);
		const initial = paints;
		assert.ok(initial > 0);
		const edit = (text: string) => {
			model.applyEdits([{ range: new Range(1, 1, 1, 2), text }]);
			view.render(true, true);
		};
		edit('a');
		edit('b');
		assert.equal(paints, initial);
		await new Promise(resolve => setTimeout(resolve, 32));
		view.render(true, false);
		assert.equal(paints, initial + 1);
		edit('c');
		view.dispose();
		await new Promise(resolve => setTimeout(resolve, 32));
		assert.equal(paints, initial + 1);
	} finally {
		dom.window.close();
	}
});

test('Quick Diff decorations project into the overview ruler and minimap gutter', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const minimapPaint = recordCanvasPaint(dom);
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('same\nadded\nmodified\nafter delete');
	using decorations = new TextDecorationCollection<'added' | 'modified' | 'deleted'>(model);
	decorations.replaceAll([
		{
			range: Range.fromPositions(new Position((1) + 1, (0) + 1)),
			stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
			options: { description: 'added diff', minimap: { color: themeColorFromId(diffInsertedLineMarker), position: MinimapPosition.Gutter } },
			metadata: 'added',
		},
		{
			range: Range.fromPositions(new Position((2) + 1, (0) + 1)),
			stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
			options: { description: 'modified diff', overviewRuler: { color: themeColorFromId(warningForeground), position: OverviewRulerLane.Left } },
			metadata: 'modified',
		},
		{
			range: Range.fromPositions(new Position((3) + 1, (0) + 1)),
			stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
			options: {
				description: 'deleted diff',
				overviewRuler: { color: themeColorFromId(errorForeground), position: OverviewRulerLane.Left },
				minimap: { color: themeColorFromId(errorForeground), position: MinimapPosition.Gutter },
			},
			metadata: 'deleted',
		},
	]);
	using viewport = new View({
		container,
		model,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
	});
	viewport.layout({ width: 300, height: 80 });
	viewport.render(true, false);

	assert.deepEqual(overviewMarkerColors(minimapPaint), ['#cca700', '#f48771']);
	assert.deepEqual(overviewCursorColors(minimapPaint), [darkColorTheme.getColor(editorCursorForeground)!.transparent(0.7).toString()]);
	assert.equal(requiredElement(viewport.domNode.domNode, '.decorationsOverviewRuler').getAttribute('aria-hidden'), 'true');
	assert.deepEqual(minimapMarkers(minimapPaint), [
		{ fill: '#89d185', top: 2 },
		{ fill: '#f48771', top: 6 },
	]);
	dom.window.close();
});

test('Overview ruler omits cursor markers when hideCursorInOverviewRuler is enabled', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const paint = recordCanvasPaint(dom);
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('first\nsecond');
	using viewport = new View({
		container,
		model,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
		cursorOptions: { hideCursorInOverviewRuler: true },
	});
	viewport.layout({ width: 240, height: 40 });
	viewport.render(true, false);

	assert.deepEqual(overviewCursorColors(paint), []);
	dom.window.close();
});

test('caret geometry ignores the previous DOM between an edit and rendering', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	try {
		const document = dom.window.document;
		const createRange = document.createRange.bind(document);
		let reads = 0;
		document.createRange = () => {
			const range = createRange();
			range.getClientRects = () => {
				reads++;
				return [testRectangle(120, 0, 0)] as unknown as DOMRectList;
			};
			return range;
		};
		using model = new TextModel('abc אבג');
		using view = new View({
			container: requiredElement(document, 'main'), model, minimap: { enabled: false },
			textMeasurer: new FixedTextMeasurer(), textDirection: EditorTextDirection.Auto,
		});
		view.layout({ width: 300, height: 80 });
		view.render(true, false);
		const position = new Position(1, 2);
		view.getPositionContentCoordinates(position);
		assert.ok(reads > 0);
		model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
		const previous = reads;
		view.getPositionContentCoordinates(position);
		assert.equal(reads, previous);
		view.render(true, false);
		const rendered = reads;
		view.getPositionContentCoordinates(position);
		assert.ok(reads > rendered);
	} finally {
		dom.window.close();
	}
});

test('Decoration overlays use browser range rectangles for RTL text', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = requiredElement(dom.window.document, 'main');
	const createRange = dom.window.document.createRange.bind(dom.window.document);
	Object.defineProperty(dom.window.document, 'createRange', {
		configurable: true,
		value: () => {
			const range = createRange();
			Object.defineProperty(range, 'getClientRects', {
				configurable: true,
				value: () => [testRectangle(150, 0, 20), testRectangle(120, 0, 15)],
			});
			return range;
		},
	});
	using model = new TextModel('abc אבג');
	using decorations = new TextDecorationCollection<void>(model);
	const id = decorations.add({
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (3) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: { description: 'rtl match', className: 'findMatch' },
		metadata: undefined,
	});
	const viewport = new View({
		container,
		model,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
		textDirection: EditorTextDirection.RightToLeft,
	});
	viewport.layout({ width: 200, height: 40 });
	viewport.render(true, false);
	const line = requiredElement<HTMLElement>(viewport.domNode.domNode, '.view-line');
	Object.defineProperty(line, 'getBoundingClientRect', {
		configurable: true,
		value: () => testRectangle(100, 0, 200),
	});
	decorations.update(id, {
		range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (3) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: { description: 'rtl match', className: 'findMatch' },
		metadata: undefined,
	});
	viewport.render(true, false);

	const textLeft = viewport.getLayoutInfo().contentLeft + 12;
	assert.deepEqual(decorationElements(viewport.domNode.domNode).map(element => ({ left: element.style.left, width: element.style.width })), [
		{ left: `${textLeft + 20}px`, width: '15px' },
		{ left: `${textLeft + 50}px`, width: '20px' },
	]);
	viewport.dispose();
	dom.window.close();
});

test('Decoration overlays split at soft-wrapped visual line boundaries', () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('abcdef');
	using decorations = new TextDecorationCollection<void>(model);
	decorations.add({
		range: Range.fromPositions(new Position((0) + 1, (1) + 1), new Position((0) + 1, (5) + 1)),
		stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		options: { description: 'wrapped match', className: 'findMatch' },
		metadata: undefined,
	});
	using viewport = new View({
		container,
		model,
		glyphMargin: false,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
		lineWrapping: EditorLineWrapping.On,
		minimap: { enabled: false },
	});
	viewport.layout({ width: 70, height: 60 });
	viewport.render(true, false);
	const textLeft = viewport.getLayoutInfo().contentLeft + 12;
	assert.deepEqual(decorationElements(viewport.domNode.domNode).map(element => ({
		lineIndex: element.parentElement?.dataset.lineIndex,
		left: element.style.left,
		width: element.style.width,
	})), [{
		lineIndex: '0',
		left: `${textLeft + 8}px`,
		width: '8px',
	}, {
		lineIndex: '1',
		left: `${textLeft}px`,
		width: '16px',
	}, {
		lineIndex: '2',
		left: `${textLeft}px`,
		width: '8px',
	}]);

	dom.window.close();
});

test('Versioned diagnostics project named severity underlines and invalidate', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = requiredElement(dom.window.document, 'main');
	using model = new TextModel('abcd\nefgh\nijkl\nmnop');
	using store = createLanguageDiagnosticStore(model);
	using bridge = new LanguageDiagnosticDecorationBridge(store);
	const viewport = new View({
		container,
		model,
		lineHeight: 20,
		textMeasurer: new FixedTextMeasurer(),
	});
	viewport.layout({ width: 200, height: 80 });
	viewport.render(true, false);
	assert.equal(store.accept({
		requestId: 1,
		textModel: model,
		modelVersion: 1,
		value: {
			diagnostics: [
				{
					range: Range.fromPositions(new Position((0) + 1, (1) + 1), new Position((0) + 1, (3) + 1)),
					severity: LanguageDiagnosticSeverity.Error,
					message: 'error',
					source: 'language.lexical',
					code: 'E100',
				},
				{
					range: Range.fromPositions(new Position((1) + 1, (0) + 1), new Position((1) + 1, (2) + 1)),
					severity: LanguageDiagnosticSeverity.Warning,
					message: 'warning',
				},
				{
					range: Range.fromPositions(new Position((2) + 1, (0) + 1), new Position((2) + 1, (2) + 1)),
					severity: LanguageDiagnosticSeverity.Information,
					message: 'information',
				},
				{
					range: Range.fromPositions(new Position((3) + 1, (1) + 1)),
					severity: LanguageDiagnosticSeverity.Hint,
					message: 'hint',
				},
			],
		},
	}), LanguageResultAcceptance.Applied);
	viewport.render(true, false);

	assert.deepEqual(decorationElements(viewport.domNode.domNode).map(element => ({
		className: decorationClassName(element),
		lineIndex: element.parentElement?.dataset.lineIndex,
	})), [{
		className: 'squiggly-error',
		lineIndex: '0',
	}, {
		className: 'squiggly-warning',
		lineIndex: '1',
	}, {
		className: 'squiggly-info',
		lineIndex: '2',
	}, {
		className: 'squiggly-hint',
		lineIndex: '3',
	}]);
	assert.deepEqual(model.getAllDecorations().map(decoration => hoverMessageValue(decoration.options.hoverMessage)), [
		'language.lexical E100: error',
		'warning',
		'information',
		'hint',
	]);

	model.applyEdits([{
		range: Range.fromPositions(new Position((0) + 1, (0) + 1)),
		text: 'X',
	}]);
	viewport.render(true, false);
	assert.deepEqual(decorationElements(viewport.domNode.domNode), []);
	assert.equal(store.result, undefined);

	viewport.dispose();
	assert.equal(store.accept({
		requestId: 2,
		textModel: model,
		modelVersion: 2,
		value: {
			diagnostics: [{
				range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (1) + 1)),
				severity: LanguageDiagnosticSeverity.Error,
				message: 'after viewport',
			}],
		},
	}), LanguageResultAcceptance.Applied);
	assert.equal(bridge.decorations.size, 1);
	dom.window.close();
});

function requiredElement<T extends Element = HTMLElement>(
	container: ParentNode,
	selector: string,
): T {
	const element = container.querySelector<T>(selector);
	assert.ok(element, `Expected ${selector}`);
	return element;
}

function decorationElements(container: ParentNode): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>(
		'.view-overlays .cdr',
	)];
}

function decorationClassName(element: HTMLElement): string | undefined {
	return [...element.classList].find(className => className !== 'cdr');
}

function hoverMessageValue(message: { readonly value: string; } | readonly { readonly value: string; }[] | null | undefined): string | undefined {
	if (!message) return undefined;
	return 'value' in message ? message.value : message[0]?.value;
}

function testRectangle(left: number, top: number, width: number): DOMRect {
	return { left, top, width, height: 20, right: left + width, bottom: top + 20, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

interface CanvasPaint {
	readonly frame: number;
	readonly kind: 'minimap' | 'overview';
	readonly canvasHeight: number;
	readonly fill: string;
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

function recordCanvasPaint(dom: JSDOM, onMinimapPaint?: () => void): CanvasPaint[] {
	const paint: CanvasPaint[] = [];
	let frame = 0;
	const getContext = function (this: HTMLCanvasElement) {
		const canvas = this;
		const kind = this.classList.contains('decorationsOverviewRuler') ? 'overview' : 'minimap';
		const context = {
			fillStyle: '',
			globalAlpha: 1,
			lineWidth: 1,
			strokeStyle: '',
			clearRect(): void { frame += 1; },
			createImageData(width: number, height: number): ImageData {
				return { width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' };
			},
			putImageData(): void { if (kind === 'minimap') onMinimapPaint?.(); },
			fillRect(left: number, top: number, width: number, height: number): void {
				paint.push({ frame, kind, canvasHeight: canvas.height, fill: String(this.fillStyle), left, top, width, height });
			},
			beginPath(): void { },
			moveTo(): void { },
			lineTo(): void { },
			stroke(): void { },
		};
		return context as unknown as CanvasRenderingContext2D;
	} as unknown as typeof dom.window.HTMLCanvasElement.prototype.getContext;
	dom.window.HTMLCanvasElement.prototype.getContext = getContext;
	browserEnvironment.window.HTMLCanvasElement.prototype.getContext = getContext;
	return paint;
}

function minimapMarkers(paint: readonly CanvasPaint[]): readonly { readonly fill: string; readonly top: number; }[] {
	const frame = paint.filter(entry => entry.kind === 'minimap').at(-1)?.frame;
	return paint.filter(entry => entry.kind === 'minimap' && entry.frame === frame && entry.width === 3).map(entry => ({ fill: entry.fill, top: entry.top }));
}

function overviewMarkerColors(paint: readonly CanvasPaint[]): readonly string[] {
	const frame = paint.filter(entry => entry.kind === 'overview').at(-1)?.frame;
	return paint.filter(entry => entry.kind === 'overview' && entry.frame === frame && entry.height > 2 && entry.height < entry.canvasHeight).map(entry => entry.fill);
}

function overviewCursorColors(paint: readonly CanvasPaint[]): readonly string[] {
	const frame = paint.filter(entry => entry.kind === 'overview').at(-1)?.frame;
	return paint.filter(entry => entry.kind === 'overview' && entry.frame === frame && entry.height === 2).map(entry => entry.fill);
}

class DecorationQueryModel extends TextModel {
	public readonly decorationQueries: Range[] = [];

	public override getDecorationsInRange(...args: Parameters<TextModel['getDecorationsInRange']>): ReturnType<TextModel['getDecorationsInRange']> {
		this.decorationQueries.push(Range.lift(args[0]));
		return super.getDecorationsInRange(...args);
	}
}

class FixedTextMeasurer implements TextMeasurer {
	readonly horizontalPadding = 24;
	readonly contentLeftPadding = 12;

	refresh(): boolean {
		return false;
	}

	measureLineWidth(text: string): number {
		return [...text].length * 10;
	}
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());

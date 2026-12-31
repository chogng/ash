import './testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { ViewLineOptions } from '../../browser/viewParts/viewLines/viewLineOptions.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { Range } from '../../common/core/range.js';
import { InlineDecoration, InlineDecorationType } from '../../common/viewModel/inlineDecorations.js';
import { createTestConfiguration } from './config/testConfiguration.js';

const { SemanticTokenPresentation } = await import('../../browser/viewParts/viewLines/viewLine.js');
const { ViewLine, projectStanzaSemanticTokenLine } = await import('../../browser/viewParts/viewLines/viewLine.js');
const { DomReadingContext } = await import('../../browser/viewParts/viewLines/domReadingContext.js');

test('Entering rows preserve mixed text boundaries, escaped content and complex fallback lines', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const host = dom.window.document.body;
		using configuration = createTestConfiguration(host, { renderWhitespace: 'none' });
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const input = (text: string, index: number) => ({
			visualLine: {
				visualLineIndex: index, logicalLineIndex: index, startColumn: 0, endColumn: text.length,
				firstForLogicalLine: true, lastForLogicalLine: true,
			},
			gpu: false, text, decorations: [],
			tokens: [{ startColumn: 1, endColumn: 3, presentation: SemanticTokenPresentation.Keyword, syntaxPresentation: { foreground: '#123456' } }],
		});
		const inputs = ['\tfn <img src=x> &amp; 😊', '\tfn\0x', '\tfn\rx', '\tfn\tx'].map(input);
		const lines = ViewLine.createLines(host, options, 4, inputs);
		for (const [index, line] of lines.entries()) {
			assert.equal(line.getDomNode().textContent, inputs[index]!.text);
			assert.equal(line.getDomNode().querySelector('img'), null);
		}
		const line = lines[0]!;
		const text = line.getDomNode().firstElementChild!;
		const nodes = [...text.childNodes];
		assert.deepEqual(nodes.map(node => node.nodeType), [3, 1, 3]);
		assert.equal(line.getColumnOfNodeOffset(nodes[0]!, 1), 2);
		assert.equal(line.getColumnOfNodeOffset(nodes[1]!, 1), 3);
		assert.equal(line.getColumnOfNodeOffset(nodes[2]!, 1), 5);
		line.renderInput(input('\tfn 😊', 0));
		nodes.forEach((node, i) => assert.equal(text.childNodes[i], node));
		assert.equal(line.getColumnOfNodeOffset(nodes[2]!, 3), 7);
		line.renderInput({ ...input('\tfn 😊', 0), decorations: [new InlineDecoration(new Range(1, 5, 1, 7), 'change', InlineDecorationType.Regular)] });
		assert.equal(text.querySelector('.change')?.textContent, '😊');
	} finally {
		dom.window.close();
	}
});

test('ViewLine clips spanning inline decorations to each visible row', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body, { renderWhitespace: 'none' });
		const decoration = new InlineDecoration(new Range(1, 2, 3, 2), 'spanning-reference', InlineDecorationType.Regular);
		for (const [index, text, marked] of [[0, 'first', 'irst'], [1, 'middle', 'middle'], [2, 'last', 'l']] as const) {
			const line = new ViewLine(dom.window.document.body, index, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
			line.renderLine(text, [], 0, [decoration], index + 1);
			assert.equal(line.getDomNode().textContent, text);
			assert.equal(line.getDomNode().querySelector('.spanning-reference')?.textContent, marked);
		}
	} finally {
		dom.window.close();
	}
});

test('fresh virtual rows share syntax styles without sharing text, decoration classes or columns', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const host = dom.window.document.body;
		using configuration = createTestConfiguration(host, { renderWhitespace: 'none' });
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const syntaxPresentation = Object.freeze({ foreground: '#123456' });
		const token = { startColumn: 1, endColumn: 3, syntaxPresentation };
		const first = new ViewLine(host, 0, options, 4);
		const second = new ViewLine(host, 1, options, 4);
		first.renderLine('a😊x', [token], 0, [new InlineDecoration(new Range(1, 2, 1, 4), 'change', InlineDecorationType.Regular)]);
		second.renderLine('abcd', [token], 0, [], 2);
		const marked = first.getDomNode().querySelector<HTMLElement>('.change')!;
		const plain = second.getDomNode().querySelector<HTMLElement>('.stanza-editor-token')!;
		assert.equal(marked.textContent, '😊');
		assert.equal(plain.textContent, 'bc');
		assert.equal(plain.classList.contains('change'), false);
		assert.equal(plain.style.getPropertyValue('--ash-editor-token-foreground'), '#123456');
		assert.equal(first.getColumnOfNodeOffset(marked, 2), 4);
		assert.equal(second.getColumnOfNodeOffset(plain, 1), 3);
	} finally {
		dom.window.close();
	}
});

test('ViewLine owns rendering, character mapping, geometry, and width state', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = createTestConfiguration(dom.window.document.body, { renderWhitespace: 'none' });
	const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
	const row = line.getDomNode();
	const textElement = row.firstElementChild as HTMLElement;
	assert.equal(row.children.length, 1);
	assert.equal(line.renderLine('ab😊cd', [{ startColumn: 2, endColumn: 4, presentation: SemanticTokenPresentation.String }]), true);
	assert.equal(textElement.textContent, 'ab😊cd');
	assert.deepEqual([...textElement.children].map(child => child.textContent), ['ab', '😊', 'cd']);
	assert.equal(line.getColumnOfNodeOffset(textElement.children[2] as HTMLElement, 1), 6);

	Object.defineProperty(row, 'getBoundingClientRect', { configurable: true, value: () => rectangle(100, 0, 100) });
	Object.defineProperty(row, 'offsetWidth', { configurable: true, value: 100 });
	Object.defineProperty(textElement, 'getBoundingClientRect', { configurable: true, value: () => rectangle(100, 0, 50) });
	const createRange = dom.window.document.createRange.bind(dom.window.document);
	Object.defineProperty(dom.window.document, 'createRange', {
		configurable: true,
		value: () => {
			const range = createRange();
			Object.defineProperty(range, 'getClientRects', { configurable: true, value: () => [rectangle(130, 0, 0)] });
			return range;
		},
	});
	const context = new DomReadingContext(row, textElement);
	assert.equal(line.getVisibleRangesForRange(1, 5, 5, context)?.ranges[0]?.left, 30);
	assert.equal(line.getWidthIsFast(), false);
	assert.equal(line.getWidth(context), 50);
	assert.equal(line.getWidthIsFast(), true);
	assert.equal(line.needsMonospaceFontCheck(), true);
	assert.equal(line.monospaceAssumptionsAreValid(), false);
	line.onMonospaceAssumptionsInvalidated();
	assert.equal(line.needsMonospaceFontCheck(), false);
	assert.equal(line.monospaceAssumptionsAreValid(), true);
	line.resetCachedWidth();
	assert.equal(line.getWidthIsFast(), false);
	assert.equal(line.onSelectionChanged(), false);
	line.onOptionsChanged(new ViewLineOptions(configuration, ColorScheme.HighContrastDark));
	assert.equal(line.onSelectionChanged(), true);
	dom.window.close();
});

test('Unchanged token and decoration notifications retain spans and measured widths', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body, { renderWhitespace: 'none', disableMonospaceOptimizations: true });
		const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		line.renderLine('sample', [{ startColumn: 0, endColumn: 6, presentation: SemanticTokenPresentation.Keyword }]);
		const textElement = line.getDomNode().firstElementChild as HTMLElement;
		const span = textElement.firstElementChild;
		let measurements = 0;
		Object.defineProperty(textElement, 'offsetWidth', { get: () => { measurements += 1; return 60; } });
		assert.equal(line.getWidth(null), 60);
		line.onTokensChanged();
		line.onDecorationsChanged();
		assert.equal(line.renderLine('sample', [{ startColumn: 0, endColumn: 6, presentation: SemanticTokenPresentation.Keyword }]), false);
		assert.strictEqual(textElement.firstElementChild, span);
		assert.equal(line.getWidth(null), 60);
		assert.equal(measurements, 1);
		assert.equal(line.getColumnOfNodeOffset(span as HTMLElement, 3), 4);
		line.onTokensChanged();
		assert.equal(line.renderLine('sample', [{ startColumn: 0, endColumn: 6, presentation: SemanticTokenPresentation.String }]), true);
		assert.notStrictEqual(textElement.firstElementChild, span);
		assert.equal(line.getWidth(null), 60);
		assert.equal(measurements, 2);
		assert.ok(textElement.querySelector('.token-string'));
	} finally {
		dom.window.close();
	}
});

test('Edits retain styled text nodes while updating columns and rebuilding changed gaps', () => {
	const dom = new JSDOM('<main></main>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body);
		const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		const render = (name: string, space: string) => {
			const start = name.length + space.length;
			line.renderLine(name + space + '42', [
				{ startColumn: 0, endColumn: name.length, presentation: SemanticTokenPresentation.Variable },
				{ startColumn: start, endColumn: start + 2, presentation: SemanticTokenPresentation.Number },
			]);
		};
		render('n', ' ');
		const row = line.getDomNode().firstElementChild!;
		const first = row.firstElementChild!.firstChild;
		const last = row.lastElementChild as HTMLElement;
		render('total', '\t');
		assert.equal(row.textContent, 'total\t42');
		assert.strictEqual(row.firstElementChild!.firstChild, first);
		assert.strictEqual(row.lastElementChild, last);
		assert.equal(line.getColumnOfNodeOffset(last, 1), 8);
		render('total', '');
		assert.equal(row.childElementCount, 2);
		assert.equal(row.textContent, 'total42');
	} finally {
		dom.window.close();
	}
});

test('Short rows update token boundaries, semantic metadata and split text nodes', () => {
	const dom = new JSDOM('<main></main>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body);
		const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		const render = (text: string, split: number, language: string) => line.renderLine(text, [
			{ startColumn: 0, endColumn: split, semanticType: 'variable', semanticLanguage: language },
			{ startColumn: split, endColumn: text.length, presentation: SemanticTokenPresentation.Number },
		]);
		render('abc42', 2, 'js');
		const row = line.getDomNode().firstElementChild!;
		const first = row.firstElementChild!;
		assert.equal(render('abc42', 3, 'js'), true);
		assert.strictEqual(row.firstElementChild, first);
		assert.equal(first.textContent, 'abc');
		assert.equal(line.getColumnOfNodeOffset(row.lastElementChild as HTMLElement, 0), 4);
		render('abc42', 3, 'ts');
		assert.equal(row.firstElementChild!.getAttribute('data-ash-semantic-language'), 'ts');
		(row.lastElementChild!.firstChild as Text).splitText(1);
		render('xy123', 2, 'ts');
		assert.equal(row.textContent, 'xy123');
		assert.equal(row.lastElementChild!.childNodes.length, 1);
		assert.equal(row.lastElementChild!.textContent, '123');
	} finally {
		dom.window.close();
	}
});

test('Indent and font options invalidate geometry even when text spans are unchanged', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body, { renderWhitespace: 'none', disableMonospaceOptimizations: true });
		const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		line.renderLine('sample', []);
		const textElement = line.getDomNode().firstElementChild as HTMLElement;
		const span = textElement.firstElementChild;
		Object.defineProperty(textElement, 'offsetWidth', { value: 60 });
		assert.equal(line.getWidth(null), 60);
		assert.equal(line.renderLine('sample', [], 10), true);
		assert.strictEqual(textElement.firstElementChild, span);
		assert.equal(line.getWidth(null), 70);
		line.onOptionsChanged(new ViewLineOptions(configuration, ColorScheme.HighContrastDark));
		assert.equal(line.getWidthIsFast(), false);
	} finally {
		dom.window.close();
	}
});

test('Plain ASCII widths reuse measured font advances and reset eligibility with geometry', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body);
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const line = new ViewLine(dom.window.document.body, 0, options, 4);
		const text = line.getDomNode().firstElementChild as HTMLElement;
		let reads = 0;
		Object.defineProperty(text, 'offsetWidth', { get: () => { reads++; return 91; } });
		line.renderLine('abc', [{ startColumn: 0, endColumn: 3, presentation: SemanticTokenPresentation.Keyword }], 10);
		assert.equal(line.getWidthIsFast(), true);
		assert.equal(line.getWidth(null), 10 + 3 * options.spaceWidth);
		assert.equal(reads, 0);
		assert.equal(line.needsMonospaceFontCheck(), false, 'Trusted font measurements do not need a check against the derived width');
		line.onTokensChanged();
		line.renderLine('longer', []);
		assert.equal(line.getWidth(null), 6 * options.spaceWidth);
		assert.equal(reads, 0);
		line.onOptionsChanged(options);
		assert.equal(line.getWidthIsFast(), false);
		line.renderLine('longer', []);
		assert.equal(line.getWidth(null), 6 * options.spaceWidth);
		line.resetCachedWidth();
		assert.equal(line.getWidthIsFast(), false);
		assert.equal(line.getWidth(null), 91, 'An explicit geometry reset must allow fresh DOM measurement');
		assert.equal(reads, 1);
		line.onMonospaceAssumptionsInvalidated();
		line.renderLine('plain', []);
		assert.equal(line.getWidth(null), 91);
		assert.equal(reads, 2);
	} finally {
		dom.window.close();
	}
});

test('leading tabs preserve DOM offsets and tab stops across patches and materialization', () => {
	const dom = new JSDOM('<main></main>');
	try {
		const row = dom.window.document.querySelector('main')!;
		const project = (startColumn: number, tabSize: number) => projectStanzaSemanticTokenLine(
			row, '\t'.repeat(startColumn) + 'foo', [{ startColumn, endColumn: startColumn + 3 }], tabSize,
		);
		const first = project(2, 4);
		const token = row.lastChild;
		assert.deepEqual([1, 2, 3, 4, 5, 6].map(column => first.getHorizontalOffset(column)), [0, 4, 8, 9, 10, 11]);
		assert.equal(first.getColumn(first.getDomPosition(4), 3), 4);
		assert.deepEqual(first.inflate(), [[0, 0, 0], [0, 1, 4], [1, 0, 8], [1, 1, 9], [1, 2, 10], [1, 3, 11]]);
		const patched = project(1, 8);
		assert.equal(row.lastChild, token);
		assert.equal(row.textContent, '\tfoo');
		assert.equal(patched.getHorizontalOffset(5), 11);
		assert.equal(patched.getDomPosition(2).partIndex, 1);
		assert.equal(projectStanzaSemanticTokenLine(row, '\tfoo\t!', [], 4).getHorizontalOffset(7), 9);
	} finally {
		dom.window.close();
	}
});

test('managed lines follow changes in inherited direction without flushing computed style', () => {
	const dom = new JSDOM('<main class="stanza-editor" dir="auto"></main>');
	try {
		const host = dom.window.document.querySelector('main')!;
		using configuration = createTestConfiguration(host);
		const line = new ViewLine(host, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		const row = line.getDomNode();
		host.append(row);
		line.renderLine('plain', []);
		Object.defineProperty(dom.window, 'CSS', { value: { supports: () => true } });
		let reads = 0;
		const computed = dom.window.getComputedStyle.bind(dom.window);
		dom.window.getComputedStyle = element => { reads++; return computed(element); };
		const text = row.firstElementChild as HTMLElement;
		const context = new DomReadingContext(row, text);
		assert.equal(line.getVisibleRangesForRange(1, 2, 4, context)?.ranges[0]?.width, 16);
		host.dir = 'rtl';
		assert.equal(line.isRenderedRTL(), true);
		host.dir = 'ltr';
		assert.equal(line.isRenderedRTL(), false);
		assert.equal(reads, 0);
		text.style.direction = 'rtl';
		assert.equal(line.isRenderedRTL(), true);
		assert.ok(reads > 0);
	} finally {
		dom.window.close();
	}
});

test('leading tabs use the character mapping only with matching editor tab stops', () => {
	const dom = new JSDOM('<!doctype html><body><div class="stanza-editor" style="tab-size:4"></div></body>');
	try {
		const host = dom.window.document.querySelector<HTMLElement>('.stanza-editor')!;
		using configuration = createTestConfiguration(host);
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const line = new ViewLine(host, 0, options, 4);
		host.append(line.getDomNode());
		line.renderLine('\t\treturn', []);
		assert.ok(line.getWidthIsFast());
		assert.equal(line.getWidth(null), 14 * options.spaceWidth);
		line.renderLine('a\tb', []);
		assert.equal(line.getWidthIsFast(), false);
		host.style.tabSize = '2';
		line.renderLine('\treturn', []);
		assert.equal(line.getWidthIsFast(), false);
	} finally {
		dom.window.close();
	}
});

test('Complex text, decorations, font styles, ligatures and clipped markers retain DOM widths', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = createTestConfiguration(dom.window.document.body);
		const line = new ViewLine(dom.window.document.body, 0, new ViewLineOptions(configuration, ColorScheme.Dark), 4);
		const text = line.getDomNode().firstElementChild as HTMLElement;
		let reads = 0;
		Object.defineProperty(text, 'offsetWidth', { get: () => { reads++; return 91; } });
		for (const value of ['\ttext', '中文', 'ab🙂', 'a\u0000b']) {
			line.renderLine(value, []);
			assert.equal(line.getWidthIsFast(), false);
			assert.equal(line.getWidth(null), 91);
		}
		line.renderLine('abc', [], 0, [new InlineDecoration(new Range(1, 1, 1, 2), 'custom-width', InlineDecorationType.Regular)]);
		assert.equal(line.getWidth(null), 91);
		line.renderLine('abc', [{ startColumn: 0, endColumn: 3, syntaxPresentation: { fontStyle: ['bold'] } }]);
		assert.equal(line.getWidth(null), 91);
		using ligatures = createTestConfiguration(dom.window.document.body, { fontLigatures: true });
		line.onOptionsChanged(new ViewLineOptions(ligatures, ColorScheme.Dark));
		line.renderLine('abc', []);
		assert.equal(line.getWidthIsFast(), false);
		assert.equal(line.getWidth(null), 91);
		using clipped = createTestConfiguration(dom.window.document.body, { stopRenderingLineAfter: 2 });
		line.onOptionsChanged(new ViewLineOptions(clipped, ColorScheme.Dark));
		line.renderLine('abc', []);
		assert.equal(text.textContent, 'ab…');
		assert.equal(line.getWidth(null), 91);
		assert.equal(reads, 8);
	} finally {
		dom.window.close();
	}
});

test('Neutral token styles reuse only a declared normal editor font weight', () => {
	const dom = new JSDOM('<main class="stanza-editor" style="font-weight: normal"></main>');
	try {
		const host = dom.window.document.querySelector<HTMLElement>('main')!;
		using configuration = createTestConfiguration(host);
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const line = new ViewLine(host, 0, options, 4);
		host.append(line.getDomNode());
		const text = line.getDomNode().firstElementChild as HTMLElement;
		let reads = 0;
		Object.defineProperty(text, 'offsetWidth', { get: () => { reads++; return 91; } });
		const tokens = [{ startColumn: 0, endColumn: 3, syntaxPresentation: { fontStyle: [] } }];
		line.renderLine('abc', tokens);
		assert.equal(line.getWidthIsFast(), true);
		assert.equal(line.getWidth(null), 3 * options.spaceWidth);
		assert.equal(reads, 0);
		host.style.fontWeight = '700';
		line.onOptionsChanged(options);
		line.renderLine('abc', tokens);
		assert.equal(line.getWidthIsFast(), false);
		assert.equal(line.getWidth(null), 91);
		assert.equal(reads, 1);
	} finally {
		dom.window.close();
	}
});

test('Trusted short ASCII ranges avoid layout and preserve shaped range fallbacks', () => {
	const dom = new JSDOM('<main class="stanza-editor" style="font-weight: normal"></main>');
	try {
		const host = dom.window.document.querySelector<HTMLElement>('main')!;
		using configuration = createTestConfiguration(host);
		const options = new ViewLineOptions(configuration, ColorScheme.Dark);
		const line = new ViewLine(host, 0, options, 4);
		const row = line.getDomNode();
		host.append(row);
		const text = row.firstElementChild as HTMLElement;
		let rangeReads = 0;
		const createRange = dom.window.document.createRange.bind(dom.window.document);
		dom.window.document.createRange = () => {
			const range = createRange();
			Object.defineProperty(range, 'getClientRects', { value: () => { rangeReads++; return [rectangle(130, 0, 24)]; } });
			return range;
		};
		Object.defineProperty(row, 'getBoundingClientRect', { value: () => rectangle(100, 0, 100) });
		Object.defineProperty(row, 'offsetWidth', { value: 100 });
		line.renderLine('short ASCII', [], 10);
		const context = new DomReadingContext(row, text);
		assert.deepEqual(line.getVisibleRangesForRange(1, 2, 5, context)?.ranges.map(range => [range.left, range.width]), [[18, 24]]);
		assert.equal(line.getVisibleRangesForRange(1, 5, 5, context)?.ranges[0]?.left, 42);
		assert.equal(context.didDomLayout, false);
		assert.equal(rangeReads, 0);
		assert.equal(line.getVisibleRangesForRange(1, 0, 2, context), null);
		assert.equal(line.getVisibleRangesForRange(1, 4, 2, context), null);

		const bracket = new Range(1, 2, 1, 3);
		const color = 'stanza-editor-bracket-level-1';
		line.renderLine('f()', [], 0, [new InlineDecoration(bracket, color, InlineDecorationType.Regular)]);
		assert.deepEqual(line.getVisibleRangesForRange(1, 2, 3, context)?.ranges.map(r => [r.left, r.width]), [[8, 8]]);
		assert.equal(rangeReads, 0);
		for (const decoration of [
			new InlineDecoration(bracket, color, InlineDecorationType.Regular, 2),
			new InlineDecoration(bracket, color, InlineDecorationType.RegularAffectingLetterSpacing),
			new InlineDecoration(bracket, color + ' custom-width', InlineDecorationType.Regular),
		]) {
			line.renderLine('f()', [], 0, [decoration]);
			assert.equal(line.getVisibleRangesForRange(1, 2, 3, context)?.ranges[0]?.left, 30);
		}
		for (const value of ['\ttext', '中文', 'ab🙂', 'مرحبا']) {
			line.renderLine(value, []);
			assert.equal(line.getVisibleRangesForRange(1, 1, 2, new DomReadingContext(row, text))?.ranges[0]?.left, 30);
		}
		line.renderLine('ascii', [], 0, [new InlineDecoration(new Range(1, 1, 1, 2), 'custom-width', InlineDecorationType.Regular)]);
		assert.equal(line.getVisibleRangesForRange(1, 1, 2, context)?.ranges[0]?.left, 30);
		line.renderLine('ascii', [{ startColumn: 0, endColumn: 5, syntaxPresentation: { fontStyle: ['bold'] } }]);
		assert.equal(line.getVisibleRangesForRange(1, 1, 2, context)?.ranges[0]?.left, 30);
		line.renderLine('ascii', []);
		text.style.direction = 'rtl';
		assert.equal(line.getVisibleRangesForRange(1, 1, 2, context)?.ranges[0]?.left, 30);
		text.style.direction = 'ltr';
		line.renderLine('x'.repeat(512), []);
		assert.equal(line.getVisibleRangesForRange(1, 250, 257, context)?.ranges[0]?.left, 30);
		line.onMonospaceAssumptionsInvalidated();
		line.renderLine('ascii', []);
		assert.equal(line.getVisibleRangesForRange(1, 1, 2, context)?.ranges[0]?.left, 30);
		assert.equal(rangeReads, 12);
	} finally {
		dom.window.close();
	}
});

function rectangle(left: number, top: number, width: number): DOMRect {
	return { left, top, width, height: 20, right: left + width, bottom: top + 20, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

test('Dense line decoration changes preserve unaffected spans and rebuild when boundaries move', async () => {
	const { projectStanzaSemanticTokenLine } = await import('../../browser/viewParts/viewLines/viewLine.js');
	const dom = new JSDOM();
	try {
		const line = dom.window.document.createElement('span');
		const text = 'ab'.repeat(100);
		const tokens = Array.from({ length: 100 }, (_, i) => ({
			startColumn: i * 2, endColumn: i * 2 + 2, presentation: SemanticTokenPresentation.String,
		}));
		const decorate = (end: number) => new InlineDecoration(new Range(1, 1, 1, end), 'highlight', InlineDecorationType.Regular);
		projectStanzaSemanticTokenLine(line, text, tokens, 4);
		const retained = line.children[50];
		const firstText = line.firstChild!.firstChild;
		projectStanzaSemanticTokenLine(line, text, tokens, 4, [decorate(3)]);
		assert.equal(line.querySelector('.highlight')?.textContent, 'ab');
		assert.equal(line.children[50], retained);
		assert.equal(line.firstChild!.firstChild, firstText);
		projectStanzaSemanticTokenLine(line, text, tokens, 4);
		assert.equal(line.querySelector('.highlight'), null);
		projectStanzaSemanticTokenLine(line, text, tokens, 4, [decorate(2)]);
		assert.equal(line.querySelector('.highlight')?.textContent, 'a');
		assert.equal(line.textContent, text);
	} finally {
		dom.window.close();
	}
});

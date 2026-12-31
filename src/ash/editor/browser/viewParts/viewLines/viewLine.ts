import { h, isHTMLElement, reset, fragment as createFragment } from '../../../../base/browser/dom.js';
import { FastDomNode } from '../../../../base/browser/fastDomNode.js';
import { DomReadingContext } from './domReadingContext.js';
import { RangeUtil } from './rangeUtil.js';
import { type ViewLineOptions } from './viewLineOptions.js';
import { EditorFontLigatures } from '../../../common/config/editorOptions.js';
import { SemanticTokenModifier, SemanticTokenPresentation, type ResolvedSemanticToken } from '../../../common/tokens/languageTokens.js';
import { type LanguageToken } from '../../../common/tokens/languageTokens.js';
import { CharacterMapping, DomPosition, escapeText } from '../../../common/viewLayout/viewLineRenderer.js';
import { InlineDecorationType, type InlineDecoration } from '../../../common/viewModel/inlineDecorations.js';
import { type ViewGpuContext } from '../../gpu/viewGpuContext.js';
import { FloatHorizontalRange, VisibleRanges } from '../../view/renderingContext.js';
import type { EditorVisualLine } from '../../../common/viewModel/modelLineProjection.js';
import { Range } from '../../../common/core/range.js';

export interface ViewLineInput {
	readonly visualLine: EditorVisualLine;
	readonly gpu: boolean;
	readonly text: string;
	readonly tokens: readonly ResolvedSemanticToken[];
	readonly decorations: readonly InlineDecoration[];
}

interface MonospaceMetrics {
	readonly spaceWidth: number;
	readonly requiresNormalWeight: boolean;
	readonly indentedWithTabs: boolean;
}

// The built-in bracket palette in editor.css changes only foreground color.
// Other decoration classes can change glyph advances even on ASCII lines.
function preservesMonospaceWidth(decoration: InlineDecoration): boolean {
	return decoration.type === InlineDecorationType.Regular && decoration.widthInEm === undefined
		&& /^stanza-editor-bracket-level-[1-6]$/.test(decoration.inlineClassName);
}

/** Owns one reusable virtual-line DOM subtree rendered by ViewLines. */
export class ViewLine {
	public static readonly CLASS_NAME = 'view-line';
	private _renderedViewLine: RenderedViewLine;
	private readonly _viewGpuContext: ViewGpuContext | undefined;
	private _isMaybeInvalid = true;
	private _logicalLineIndex = -1;

	public get logicalLineIndex(): number { return this._logicalLineIndex; }

	public setLogicalLineIndex(index: number): void {
		if (this._logicalLineIndex === index) return;
		this._logicalLineIndex = index;
		this.getDomNode().dataset.logicalLineIndex = String(index);
	}

	constructor(host: HTMLElement, lineIndex: number, private _options: ViewLineOptions, tabSize: number, viewGpuContext?: ViewGpuContext, row?: HTMLElement) {
		if (!Number.isSafeInteger(tabSize) || tabSize < 1) throw new RangeError('View line tab size must be a positive safe integer');
		const domNode = new FastDomNode(row ?? h(host.ownerDocument, 'div'));
		const textElement = row ? row.firstElementChild as HTMLSpanElement : h(host.ownerDocument, 'span');
		if (!row) {
			domNode.setClassName(ViewLine.CLASS_NAME);
			domNode.domNode.dataset.lineIndex = String(lineIndex);
			textElement.className = 'stanza-editor-line-text';
			domNode.domNode.append(textElement);
		}
		this._viewGpuContext = viewGpuContext;
		this._renderedViewLine = new RenderedViewLine(domNode, textElement, tabSize);
	}

	/** Parse the entering window once. Only numeric indices and validated
	 * syntax markup enter the batch. Complex lines receive empty shells. */
	public static createLines(host: HTMLElement, options: ViewLineOptions, tabSize: number, inputs: readonly ViewLineInput[]): ViewLine[] {
		let html = '';
		const runs = inputs.map(({ visualLine, text, tokens, decorations }) => {
			const index = visualLine.visualLineIndex;
			if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('Invalid view line index');
			const run = options.stopRenderingLineAfter < 0 || text.length <= options.stopRenderingLineAfter
				? compileSyntaxLine(text, tokens, tabSize, decorations, index + 1) : undefined;
			html += '<div class="view-line" data-line-index="' + index + '"><span class="stanza-editor-line-text">' + (run?.html ?? '') + '</span></div>';
			return run;
		});
		const parent = h(host.ownerDocument, 'div');
		parent.innerHTML = html;
		let row = parent.firstElementChild as HTMLElement;
		return inputs.map((input, i) => {
			const line = new ViewLine(host, input.visualLine.visualLineIndex, options, tabSize, undefined, row);
			row = row.nextElementSibling as HTMLElement;
			line.renderInput(input, runs[i]);
			return line;
		});
	}

	public renderInput(input: ViewLineInput, prepared?: SyntaxLine): void {
		this.setLogicalLineIndex(input.visualLine.logicalLineIndex);
		if (!prepared) this.getDomNode().classList.toggle('gpu-rendered', input.gpu);
		this._renderedViewLine.render(input.text, input.tokens, 0, input.decorations, input.visualLine.visualLineIndex + 1, this._options, prepared);
		this._isMaybeInvalid = false;
	}

	public getDomNode(): HTMLElement {
		return this._renderedViewLine.domNode.domNode;
	}

	public get isDirty(): boolean {
		return this._isMaybeInvalid;
	}

	public setDomNode(domNode: HTMLElement): void {
		const textElement = domNode.firstElementChild;
		if (!isHTMLElement(textElement) || textElement.tagName !== 'SPAN') {
			throw new TypeError('A view line DOM node must own one text span');
		}
		this._renderedViewLine = new RenderedViewLine(new FastDomNode(domNode), textElement as HTMLSpanElement, this._renderedViewLine.tabSize);
		if (this._logicalLineIndex >= 0) domNode.dataset.logicalLineIndex = String(this._logicalLineIndex);
		this._isMaybeInvalid = true;
	}

	public onOptionsChanged(options: ViewLineOptions): void {
		this._options = options;
		this._isMaybeInvalid = true;
		this.resetCachedWidth();
	}

	public onContentChanged(): void {
		this._isMaybeInvalid = true;
		this.resetCachedWidth();
	}

	public onTokensChanged(): void {
		this._isMaybeInvalid = true;
	}

	public onDecorationsChanged(): void {
		this._isMaybeInvalid = true;
	}

	public onSelectionChanged(): boolean {
		if (this._options.themeType === 'hcDark' || this._options.themeType === 'hcLight' || this._options.renderWhitespace === 'selection') {
			this._isMaybeInvalid = true;
			return true;
		}
		return false;
	}

	public renderLine(text: string, tokens: readonly ResolvedSemanticToken[], wrappedTextIndentWidth = 0, inlineDecorations: readonly InlineDecoration[] = [], lineNumber = 1): boolean {
		if (!Number.isFinite(wrappedTextIndentWidth) || wrappedTextIndentWidth < 0) throw new RangeError('View line indent must be finite and non-negative');
		const changed = this._renderedViewLine.render(text, tokens, wrappedTextIndentWidth, inlineDecorations, lineNumber, this._options);
		this._isMaybeInvalid = false;
		return changed;
	}

	public layoutLine(lineHeight: number): void {
		this._renderedViewLine.layout(lineHeight);
	}

	public isRenderedRTL(): boolean {
		return this._renderedViewLine.isRightToLeft();
	}

	public getWidth(context: DomReadingContext | null): number {
		return this._renderedViewLine.getWidth(context);
	}

	public getWidthIsFast(): boolean {
		return this._renderedViewLine.canReadWidthWithoutLayout;
	}

	public needsMonospaceFontCheck(): boolean {
		return this._options.useMonospaceOptimizations && this._renderedViewLine.canCheckMonospaceAssumptions;
	}

	public monospaceAssumptionsAreValid(): boolean {
		return !this.needsMonospaceFontCheck() || this._renderedViewLine.monospaceAssumptionsAreValid(this._options.spaceWidth);
	}

	public onMonospaceAssumptionsInvalidated(): void {
		this._renderedViewLine.disableMonospaceMeasurement();
		this._isMaybeInvalid = true;
	}

	public getVisibleRangesForRange(_lineNumber: number, startColumn: number, endColumn: number, context: DomReadingContext): VisibleRanges | null {
		const ranges = this._renderedViewLine.getVisibleRanges(startColumn, endColumn, context);
		if (ranges && ranges.length > 0) return new VisibleRanges(false, ranges);
		if (!this._options.useMonospaceOptimizations || this._renderedViewLine.isRightToLeft()) return null;
		const fastRange = this._renderedViewLine.getMonospaceVisibleRange(startColumn, endColumn, this._options.spaceWidth);
		return fastRange ? new VisibleRanges(false, [fastRange]) : null;
	}

	public getColumnOfNodeOffset(spanNode: Node, offset: number): number {
		return this._renderedViewLine.getColumnOfNodeOffset(spanNode, offset);
	}

	public resetCachedWidth(): void {
		this._renderedViewLine.resetCachedWidth();
	}
}

class RenderedViewLine {
	private syntaxLine?: SyntaxLine;
	private characterMapping: CharacterMapping;
	private renderedText = '';
	private wrappedTextIndentWidth = 0;
	private cachedWidth: number | undefined;
	private monospaceMetrics: MonospaceMetrics | undefined;
	private shouldUpdateWidth = true;
	private useMonospaceMeasurement = true;

	constructor(
		readonly domNode: FastDomNode<HTMLElement>,
		private readonly textElement: HTMLSpanElement,
		readonly tabSize: number,
	) {
		// Newly virtualized lines are rendered before insertion. Avoid building
		// and immediately discarding an empty DOM subtree for every row.
		this.characterMapping = new CharacterMapping(1, 1, [0, 0]);
	}

	get canReadWidthWithoutLayout(): boolean {
		return this.cachedWidth !== undefined || this.canUseMonospaceMetrics;
	}

	private get canUseMonospaceMetrics(): boolean {
		if (!this.monospaceMetrics) {
			return false;
		}
		const { requiresNormalWeight, indentedWithTabs } = this.monospaceMetrics;
		if (!requiresNormalWeight && !indentedWithTabs) return true;
		// Neutral token styles reset weight to normal. The editor stamps its
		// normalized font declaration, so no computed-style/layout read is needed.
		const style = this.domNode.domNode.closest<HTMLElement>('.stanza-editor')?.style;
		if (indentedWithTabs && style?.tabSize !== String(this.tabSize)) return false;
		return !requiresNormalWeight || style?.fontWeight === 'normal' || style?.fontWeight === '400';
	}

	get canCheckMonospaceAssumptions(): boolean {
		return !this.canUseMonospaceMetrics && this.cachedWidth !== undefined && (this.cachedWidth > this.wrappedTextIndentWidth || this.renderedText.length === 0);
	}

	render(text: string, tokens: readonly ResolvedSemanticToken[], wrappedTextIndentWidth: number, inlineDecorations: readonly InlineDecoration[], lineNumber: number, options: ViewLineOptions, prepared?: SyntaxLine): boolean {
		const stopRenderingLineAfter = options.stopRenderingLineAfter;
		const previous = this.syntaxLine;
		const run = prepared ?? (previous && (stopRenderingLineAfter < 0 || text.length <= stopRenderingLineAfter)
			? compileSyntaxLine(text, tokens, this.tabSize, inlineDecorations, lineNumber) : undefined);
		if (run && previous && run.html !== previous.html) {
			const nodes = run.styles === previous.styles ? collectSpanText(this.textElement, run.boundaries.length - 1) : undefined;
			if (nodes) patchSpanText(nodes, text, run.boundaries);
			else this.textElement.innerHTML = run.html;
		}
		this.syntaxLine = run && previous?.html === run.html ? previous : run;
		const characterMapping = this.syntaxLine?.mapping ?? projectStanzaSemanticTokenLine(this.textElement, text, tokens, this.tabSize, inlineDecorations, lineNumber, stopRenderingLineAfter);
		const changed = characterMapping !== this.characterMapping || wrappedTextIndentWidth !== this.wrappedTextIndentWidth;
		if (!changed && !this.shouldUpdateWidth) {
			return false;
		}
		if (changed) {
			this.characterMapping = characterMapping;
			if (wrappedTextIndentWidth !== this.wrappedTextIndentWidth) this.textElement.style.marginInlineStart = `${wrappedTextIndentWidth}px`;
			this.renderedText = stopRenderingLineAfter < 0 ? text : text.slice(0, stopRenderingLineAfter);
			this.wrappedTextIndentWidth = wrappedTextIndentWidth;
		}
		this.resetCachedWidth();
		// Retained inputs keep their eligibility with the width cache. Arbitrary
		// decorations, font styles and non-basic text still require DOM advances.
		this.monospaceMetrics = this.useMonospaceMeasurement && options.useMonospaceOptimizations && options.fontLigatures === EditorFontLigatures.OFF
			&& /^\t*[\x20-\x7e]*$/u.test(text) && inlineDecorations.every(preservesMonospaceWidth)
			&& tokens.every(token => !token.modifiers?.length && !token.syntaxPresentation?.fontStyle?.length)
			&& (stopRenderingLineAfter < 0 || text.length <= stopRenderingLineAfter)
			? { spaceWidth: options.spaceWidth, indentedWithTabs: text.startsWith('\t'), requiresNormalWeight: tokens.some(token => token.syntaxPresentation?.fontStyle !== undefined) } : undefined;
		this.shouldUpdateWidth = false;
		return changed;
	}

	layout(lineHeight: number): void {
		this.domNode.setHeight(lineHeight);
		this.domNode.setLineHeight(lineHeight);
	}

	getVisibleRanges(startColumn: number, endColumn: number, context: DomReadingContext): ReturnType<typeof RangeUtil.readHorizontalRanges> {
		if (!this.hasColumn(startColumn) || !this.hasColumn(endColumn) || endColumn < startColumn) return null;
		// Width and range geometry share the same trusted font/style eligibility.
		// Keep distant columns measured so fractional advance errors cannot accumulate.
		if (endColumn <= 256 && this.canUseMonospaceMetrics && !this.isRightToLeft()) {
			return [this.getMonospaceVisibleRange(startColumn, endColumn, this.monospaceMetrics!.spaceWidth)!];
		}
		const start = this.characterMapping.getDomPosition(startColumn);
		const end = this.characterMapping.getDomPosition(endColumn);
		return RangeUtil.readHorizontalRanges(this.textElement, start.partIndex, start.charIndex, end.partIndex, end.charIndex, context);
	}

	getMonospaceVisibleRange(startColumn: number, endColumn: number, spaceWidth: number): FloatHorizontalRange | null {
		if (!this.useMonospaceMeasurement || !this.hasColumn(startColumn) || !this.hasColumn(endColumn) || endColumn < startColumn) return null;
		const start = this.wrappedTextIndentWidth + this.characterMapping.getHorizontalOffset(startColumn) * spaceWidth;
		const end = this.wrappedTextIndentWidth + this.characterMapping.getHorizontalOffset(endColumn) * spaceWidth;
		return new FloatHorizontalRange(start, Math.max(0, end - start));
	}

	getColumnOfNodeOffset(spanNode: Node, offset: number): number {
		const partIndex = Array.prototype.indexOf.call(this.textElement.childNodes, spanNode) as number;
		if (partIndex < 0 || !Number.isSafeInteger(offset) || offset < 0) return -1;
		const partLength = spanNode.textContent?.length ?? 0;
		if (offset > partLength) return -1;
		return this.characterMapping.getColumn(new DomPosition(partIndex, offset), partLength);
	}

	isRightToLeft(): boolean {
		const win = this.textElement.ownerDocument.defaultView;
		// The editor sets dir on its root. :dir follows the browser's resolution
		// of dir=auto without flushing style for newly inserted lines. Standalone
		// rows and inline direction overrides still need the computed direction.
		if (win?.CSS?.supports('selector(:dir(ltr))')) {
			for (let node: HTMLElement | null = this.textElement; node; node = node.parentElement) {
				if (node.style.direction) break;
				if (node.dir && node.classList.contains('stanza-editor')) {
					return this.textElement.matches(':dir(rtl)');
				}
			}
		}
		return win?.getComputedStyle(this.textElement).direction === 'rtl';
	}

	getWidth(context: DomReadingContext | null): number {
		if (this.cachedWidth !== undefined) return this.cachedWidth;
		if (this.canUseMonospaceMetrics) {
			// The character map includes leading tabs expanded at the editor's tab stops.
			const columns = this.characterMapping.getHorizontalOffset(this.renderedText.length + 1);
			this.cachedWidth = this.wrappedTextIndentWidth + columns * this.monospaceMetrics!.spaceWidth;
			return this.cachedWidth;
		}
		const width = context
			? this.textElement.getBoundingClientRect().width / context.clientRectScale
			: this.textElement.offsetWidth;
		context?.markDidDomLayout();
		this.cachedWidth = this.wrappedTextIndentWidth + Math.max(0, width);
		return this.cachedWidth;
	}

	monospaceAssumptionsAreValid(spaceWidth: number): boolean {
		if (!this.useMonospaceMeasurement || this.cachedWidth === undefined) return true;
		const columns = this.characterMapping.getHorizontalOffset(this.renderedText.length + 1);
		const expected = this.wrappedTextIndentWidth + columns * spaceWidth;
		return Math.abs(expected - this.cachedWidth) <= Math.max(0.5, spaceWidth * 0.1);
	}

	disableMonospaceMeasurement(): void {
		this.useMonospaceMeasurement = false;
		this.resetCachedWidth();
	}

	resetCachedWidth(): void {
		this.cachedWidth = undefined;
		this.monospaceMetrics = undefined;
		this.shouldUpdateWidth = true;
	}

	private hasColumn(column: number): boolean {
		return Number.isSafeInteger(column) && column >= 1 && column <= this.renderedText.length + 1;
	}
}

export { SemanticTokenModifier, SemanticTokenPresentation } from '../../../common/tokens/languageTokens.js';
export type { ResolvedSemanticToken, SemanticTokenSource } from '../../../common/tokens/languageTokens.js';

// Token batches can change other lines. Keep the successful DOM input here so
// both visible rows and inline deleted zones retain unchanged spans and mapping.
// Weak keys let the row/zone owner release this render cache with its DOM.
const denseTokenKeys = new WeakMap<readonly ResolvedSemanticToken[], string>();
const renderedLineInputs = new WeakMap<HTMLElement, {
	readonly key: string;
	readonly tokenKey: string;
	readonly decorationKey: string;
	readonly spanStyles?: string;
	readonly mapping: CharacterMapping;
	readonly segments?: { boundaries: number[]; decorated: Set<number>; };
}>();

// A patch must be able to update the entire row. Check for split or missing
// text nodes before writing any of them.
function collectSpanText(element: HTMLElement, count: number): Text[] | undefined {
	const nodes: Text[] = [];
	for (let span = element.firstChild; span; span = span.nextSibling) {
		if (span.nodeType === 3) {
			nodes.push(span as Text);
			continue;
		}
		const node = span.firstChild;
		if (node?.nodeType !== 3 || node.nextSibling) return undefined;
		nodes.push(node as Text);
	}
	return nodes.length === count ? nodes : undefined;
}

function patchSpanText(nodes: readonly Text[], text: string, boundaries: readonly number[]): void {
	for (let i = 0; i < nodes.length; i++) {
		const value = text.slice(boundaries[i], boundaries[i + 1]);
		if (nodes[i]!.data !== value) nodes[i]!.data = value;
	}
}

interface SyntaxLine {
	readonly html: string;
	readonly styles: string;
	readonly boundaries: readonly number[];
	readonly mapping: CharacterMapping;
}

// The common syntax-only case can emit the span run and its UTF-16 mapping
// together. CSS classes come from the validated token enum and built-in bracket
// palette. Arbitrary styles, injected content and semantic metadata use the DOM path.
function compileSyntaxLine(
	text: string, tokens: readonly ResolvedSemanticToken[], tabSize: number,
	decorations: readonly InlineDecoration[], lineNumber: number,
): SyntaxLine | undefined {
	if (!text.length || tokens.length > 32 || /[\0\r]/.test(text)) return undefined;
	validateLineTokens(text, tokens);
	let tabs = 0;
	while (text.charCodeAt(tabs) === 9) tabs++;
	if (text.includes('\t', tabs)) return undefined;
	let last = 0;
	for (const d of decorations) {
		const r = d.range;
		if (!preservesMonospaceWidth(d) || !Number.isSafeInteger(r.startColumn) || r.startLineNumber !== lineNumber || r.endLineNumber !== lineNumber
			|| r.startColumn <= last || r.endColumn !== r.startColumn + 1 || r.startColumn > text.length) return undefined;
		last = r.startColumn;
	}
	for (const token of tokens) {
		const style = token.syntaxPresentation;
		if (token.semanticType || token.modifiers?.length || style?.background !== undefined || style?.fontStyle !== undefined
			|| (style?.foreground !== undefined && !/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(style.foreground))) return undefined;
	}

	const boundaries = [0];
	let html = '', styles = '';
	let tokenIndex = 0, decorationIndex = 0;
	for (let start = 0; start < text.length;) {
		const next = tokens[tokenIndex];
		const token = next && next.startColumn <= start ? next : undefined;
		const bracket = decorations[decorationIndex];
		const stop = bracket ? bracket.range.startColumn - 1 : text.length;
		const decorated = start === stop;
		const end = decorated ? start + 1 : Math.min(stop, token?.endColumn ?? next?.startColumn ?? text.length);
		// A gap between styled spans is already a single DOM text run.
		// Keep the traditional anchor span on a wholly unstyled line.
		let open = start === 0 && end === text.length ? '<span>' : '';
		if (token || decorated) {
			const color = token?.syntaxPresentation?.foreground;
			const style = color ? ' style="--ash-editor-token-foreground:' + color + '"' : '';
			const presentation = token?.presentation ? ' ' + token.presentation : '';
			const decoration = decorated ? ' ' + bracket!.inlineClassName : '';
			open = '<span class="stanza-editor-token' + presentation + decoration + '"' + style + '>';
		}
		styles += open || '#';
		const content = escapeText(text.slice(start, end));
		html += open ? open + content + '</span>' : content;
		boundaries.push(end);
		if (decorated) decorationIndex++;
		if (token?.endColumn === end) tokenIndex++;
		start = end;
	}
	const mapping = new CharacterMapping(text.length + 1, boundaries.length - 1, boundaries, tabs, tabSize);
	return { html, styles, boundaries, mapping };
}

/** Projects one line transactionally while preserving its exact source text. */
export function projectStanzaSemanticTokenLine(
	element: HTMLElement,
	lineText: string,
	tokens: readonly ResolvedSemanticToken[],
	tabSize = 4,
	inlineDecorations: readonly InlineDecoration[] = [],
	lineNumber = 1,
	stopRenderingLineAfter = -1,
): CharacterMapping {
	validateLineTokens(lineText, tokens);
	if (!Number.isSafeInteger(tabSize) || tabSize < 1) throw new RangeError('Stanza semantic line tab size must be a positive safe integer');
	const visibleText = stopRenderingLineAfter < 0 ? lineText : lineText.slice(0, stopRenderingLineAfter);
	const inputs = JSON.stringify([visibleText, visibleText.length < lineText.length, tabSize, lineNumber]);
	// Short undecorated rows have one span per token and one per gap.
	// Serialize the styles once. Offsets affect mapping, but only a change
	// in styles or gaps requires replacing the spans.
	let spanStyles: string | undefined;
	let tokenKey: string;
	if (!inlineDecorations.length && visibleText.length > 0 && visibleText.length === lineText.length && tokens.length <= 32) {
		const offsets: number[] = [];
		const styles = tokens.map((token, i) => {
			offsets.push(token.startColumn, token.endColumn);
			return [token.startColumn > (tokens[i - 1]?.endColumn ?? 0), token.presentation, token.modifiers,
			token.syntaxPresentation, token.semanticType, token.semanticModifiers, token.semanticLanguage];
		});
		spanStyles = JSON.stringify([styles, (tokens.at(-1)?.endColumn ?? 0) < visibleText.length]);
		tokenKey = JSON.stringify(offsets);
	} else {
		tokenKey = denseTokenKeys.get(tokens) ?? JSON.stringify(tokens);
		if (tokens.length >= 64 && !denseTokenKeys.has(tokens) && Object.isFrozen(tokens) && tokens.every(Object.isFrozen)) denseTokenKeys.set(tokens, tokenKey);
	}
	const decorationKey = inlineDecorations.length ? JSON.stringify(inlineDecorations) : '';
	const previous = renderedLineInputs.get(element);
	const sameTokens = previous?.key === inputs && previous.tokenKey === tokenKey && previous.spanStyles === spanStyles;
	if (sameTokens && previous.decorationKey === decorationKey) {
		return previous.mapping;
	}
	const ownerDocument = element.ownerDocument;
	// View ranges can span wrapped rows. Only the first and last row use the range's endpoint columns.
	const lineDecorations = inlineDecorations
		.filter(decoration => decoration.range.startLineNumber <= lineNumber && decoration.range.endLineNumber >= lineNumber)
		.map(decoration => ({
			...decoration,
			range: new Range(
				lineNumber, decoration.range.startLineNumber === lineNumber ? decoration.range.startColumn : 1,
				lineNumber, decoration.range.endLineNumber === lineNumber ? decoration.range.endColumn : visibleText.length + 1,
			),
		}))
		.filter(decoration => decoration.range.startColumn - 1 <= visibleText.length);
	const boundary = (column: number) => Math.max(0, Math.min(visibleText.length, column));
	// Validated tokens are sorted and disjoint. Only decorations can insert
	// arbitrary boundaries between them.
	let boundaries = [0];
	for (const token of tokens) {
		if (token.startColumn >= visibleText.length) break;
		if (token.startColumn > boundaries.at(-1)!) boundaries.push(token.startColumn);
		boundaries.push(boundary(token.endColumn));
	}
	if (boundaries.at(-1)! < visibleText.length) boundaries.push(visibleText.length);
	if (lineDecorations.length) {
		const stops = new Set(boundaries);
		for (const { range } of lineDecorations) {
			stops.add(boundary(range.startColumn - 1));
			stops.add(boundary(range.endColumn - 1));
		}
		boundaries = [...stops].sort((a, b) => a - b);
	}
	// Leading tabs each occupy exactly one tab stop. Only interior tabs and
	// injected spans require walking every character to map visual columns.
	let leadingTabs = 0;
	while (visibleText.charCodeAt(leadingTabs) === 9) leadingTabs++;
	const direct = visibleText.length > 0 && !visibleText.includes('\t', leadingTabs) && !lineDecorations.some(d => d.type === InlineDecorationType.WidthOnly);
	const characterMapping = new CharacterMapping(visibleText.length + 1, Math.max(1, boundaries.length - 1), direct ? boundaries : undefined, leadingTabs, tabSize);
	const patchText = spanStyles !== undefined && previous?.spanStyles === spanStyles ? collectSpanText(element, boundaries.length - 1) : undefined;
	if (patchText && direct) {
		patchSpanText(patchText, visibleText, boundaries);
		renderedLineInputs.set(element, { key: inputs, tokenKey, decorationKey, spanStyles, mapping: characterMapping });
		return characterMapping;
	}
	const fragment = createFragment(ownerDocument);
	// Decoration updates on dense lines often touch just two brackets. Keep
	// unchanged spans when every segment still maps to the same DOM child.
	const segments = boundaries.length > 64 && !lineDecorations.some(d => d.type === InlineDecorationType.WidthOnly)
		? { boundaries, decorated: new Set<number>() } : undefined;
	const old = sameTokens ? previous.segments : undefined;
	const reuse = segments && old && old.boundaries.length === boundaries.length
		&& boundaries.every((value, index) => value === old.boundaries[index]) ? old : undefined;
	let visibleColumn = 0;
	if (visibleText.length === 0) {
		const appendDecorations = (type: InlineDecorationType.Before | InlineDecorationType.After) => {
			for (const decoration of lineDecorations) {
				if (decoration.type === type) {
					fragment.append(h(ownerDocument, 'span', {
						className: decoration.inlineClassName,
						attributes: { 'aria-hidden': 'true' },
					}));
				}
			}
		};
		appendDecorations(InlineDecorationType.Before);
		// The only model column sits between both groups. Map it to its own
		// empty span so the existing DOM range reader can measure its position.
		characterMapping.setColumnInfo(1, fragment.childElementCount, 0, 0);
		fragment.append(h(ownerDocument, 'span'));
		appendDecorations(InlineDecorationType.After);
	}
	let tokenIndex = 0;
	for (let index = 0; index + 1 < boundaries.length; index += 1) {
		const startColumn = boundaries[index]!;
		const endColumn = boundaries[index + 1]!;
		if (!direct) {
			for (let offset = startColumn; offset < endColumn; offset += 1) {
				characterMapping.setColumnInfo(offset + 1, index, offset - startColumn, visibleColumn);
				visibleColumn += visibleText.charCodeAt(offset) === 9 ? tabSize - visibleColumn % tabSize : 1;
			}
			if (endColumn === visibleText.length) characterMapping.setColumnInfo(visibleText.length + 1, index, endColumn - startColumn, visibleColumn);
		}
		if (patchText) {
			const node = patchText[index]!;
			const text = visibleText.slice(startColumn, endColumn);
			if (node.data !== text) node.data = text;
			continue;
		}
		for (const decoration of lineDecorations) {
			if (decoration.type !== InlineDecorationType.WidthOnly || decoration.range.startColumn - 1 !== startColumn) continue;
			const injectedElement = h(ownerDocument, 'span');
			injectedElement.className = decoration.inlineClassName;
			fragment.append(injectedElement);
		}
		while (tokenIndex < tokens.length && tokens[tokenIndex]!.endColumn <= startColumn) tokenIndex++;
		const token = tokenIndex < tokens.length && tokens[tokenIndex]!.startColumn <= startColumn ? tokens[tokenIndex] : undefined;
		const decorations = lineDecorations.filter(decoration => decoration.type !== InlineDecorationType.WidthOnly && decoration.range.startColumn - 1 <= startColumn && decoration.range.endColumn - 1 >= endColumn);
		if (decorations.length) segments?.decorated.add(index);
		else if (reuse && !reuse.decorated.has(index)) continue;
		const tokenElement = token?.syntaxPresentation
			? createStyledSpan(ownerDocument, token.syntaxPresentation) : h(ownerDocument, 'span');
		if (token || decorations.length > 0) tokenElement.className = token?.presentation
			? `stanza-editor-token ${token.presentation}` : 'stanza-editor-token';
		for (const modifier of token?.modifiers ?? []) tokenElement.classList.add(modifier);
		if (token?.semanticType) {
			tokenElement.dataset.ashSemanticType = token.semanticType;
			tokenElement.dataset.ashSemanticModifiers = token.semanticModifiers?.join(' ') ?? '';
			if (token.semanticLanguage) tokenElement.dataset.ashSemanticLanguage = token.semanticLanguage;
		}
		for (const decoration of decorations) tokenElement.classList.add(...decoration.inlineClassName.split(/\s+/u).filter(Boolean));
		tokenElement.textContent = visibleText.slice(startColumn, endColumn);
		const fixedWidth = decorations.find(decoration => decoration.widthInEm !== undefined)?.widthInEm;
		if (fixedWidth !== undefined) {
			tokenElement.style.display = 'inline-block';
			tokenElement.style.width = `${fixedWidth}em`;
			if (tokenElement.textContent === '\uFFFC') tokenElement.dataset.ashInlineObject = 'true';
		}
		if (reuse) {
			// Replacing a bracket span forces layout of the whole inline row.
			// A foreground-only change can keep both the span and its text node.
			const current = element.children[index]!;
			const nextClass = tokenElement.className;
			if (current.hasAttribute('class')) tokenElement.className = current.className;
			else tokenElement.removeAttribute('class');
			if (current.isEqualNode(tokenElement)) {
				if (current.className !== nextClass) current.className = nextClass;
			} else {
				tokenElement.className = nextClass;
				current.replaceWith(tokenElement);
			}
		} else {
			fragment.append(tokenElement);
		}
	}
	if (!reuse && !patchText && fragment.textContent !== visibleText) {
		throw new Error('Stanza semantic token projection changed line text');
	}
	if (!reuse && visibleText.length < lineText.length) {
		const marker = h(ownerDocument, 'span');
		marker.className = 'mtkcontrol';
		marker.textContent = '…';
		fragment.append(marker);
	}
	if (!reuse && !patchText) reset(element, fragment);
	renderedLineInputs.set(element, { key: inputs, tokenKey, decorationKey, spanStyles, segments, mapping: characterMapping });
	return characterMapping;
}

function validateLineTokens(lineText: string, tokens: readonly ResolvedSemanticToken[]): void {
	let previousEnd = 0;
	for (const token of tokens) {
		if (token.presentation !== undefined) validatePresentation(token.presentation);
		validateModifiers(token.modifiers);
		if (!Number.isSafeInteger(token.startColumn) || !Number.isSafeInteger(token.endColumn)) {
			throw new RangeError('Stanza semantic token columns must be safe integers');
		}
		if (token.startColumn < previousEnd || token.endColumn <= token.startColumn) {
			throw new RangeError('Stanza semantic tokens must be sorted, non-overlapping, and non-empty');
		}
		if (token.endColumn > lineText.length) {
			throw new RangeError('Stanza semantic token exceeds its line text');
		}
		previousEnd = token.endColumn;
	}
}

const presentations = new Set(Object.values(SemanticTokenPresentation));

function validatePresentation(presentation: SemanticTokenPresentation): void {
	if (!presentations.has(presentation)) {
		throw new TypeError(`Unknown Stanza semantic token presentation '${presentation}'`);
	}
}

function validateModifiers(modifiers: readonly SemanticTokenModifier[] | undefined): void {
	if (modifiers === undefined || modifiers.length === 0) return;
	if (new Set(modifiers).size !== modifiers.length || modifiers.some(modifier => !Object.values(SemanticTokenModifier).includes(modifier))) {
		throw new TypeError('Unknown or duplicate Stanza semantic token modifier');
	}
}

// Native grammar captures share one immutable presentation per theme and
// token type. Clone its parsed inline style without retaining source rows.
const styledSpans = new WeakMap<Document, WeakMap<NonNullable<LanguageToken['presentation']>, HTMLSpanElement>>();

function createStyledSpan(document: Document, presentation: NonNullable<LanguageToken['presentation']>): HTMLSpanElement {
	let templates = styledSpans.get(document);
	const template = templates?.get(presentation);
	if (template) return template.cloneNode(false) as HTMLSpanElement;
	const element = h(document, 'span');
	if (presentation.foreground !== undefined) {
		element.style.setProperty('--ash-editor-token-foreground', presentation.foreground);
	}
	if (presentation.background !== undefined) element.style.backgroundColor = presentation.background;
	if (presentation.fontStyle !== undefined) {
		element.style.fontStyle = presentation.fontStyle.includes('italic') ? 'italic' : 'normal';
		element.style.fontWeight = presentation.fontStyle.includes('bold') ? 'bold' : 'normal';
	}
	const decorations = presentation.fontStyle?.filter(style => style === 'underline' || style === 'strikethrough').map(style => style === 'strikethrough' ? 'line-through' : style) ?? [];
	if (presentation.fontStyle !== undefined) element.style.textDecorationLine = decorations.length ? decorations.join(' ') : 'none';
	if (Object.isFrozen(presentation) && (!presentation.fontStyle || Object.isFrozen(presentation.fontStyle))) {
		if (!templates) styledSpans.set(document, templates = new WeakMap());
		templates.set(presentation, element.cloneNode(false) as HTMLSpanElement);
	}
	return element;
}

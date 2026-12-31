import './viewLines.css';
import { isHTMLElement, runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { FastDomNode } from '../../../../base/browser/fastDomNode.js';
import { CharCode } from '../../../../base/common/charCode.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { resolveSemanticTokenPresentation } from '../../../common/services/semanticTokensStyling.js';
import type { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { type EditorVisualLine, type EditorVisualLineProjection } from '../../../common/viewModel/modelLineProjection.js';
import { Position } from '../../../common/core/position.js';
import { PositionAffinity } from '../../../common/model.js';
import { Range } from '../../../common/core/range.js';
import { editorSelectionForeground } from '../../../common/core/editorColorRegistry.js';
import { InlineDecoration, InlineDecorationType } from '../../../common/viewModel/inlineDecorations.js';
import { type TextModelChange } from '../../../common/core/textChange.js';
import { type ViewportData } from '../../../common/viewLayout/viewLinesViewportData.js';
import { type ViewModelDecoration } from '../../../common/viewModel/viewModelDecoration.js';
import { type TextModel } from '../../../common/model/textModel.js';
import { type IEditorConfiguration } from '../../../common/config/editorConfiguration.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { type ScrollType } from '../../../common/editorCommon.js';
import { type ColorScheme } from '../../../../platform/theme/common/theme.js';
import { type ViewContext } from '../../../common/viewModel/viewContext.js';
import { VerticalRevealType, type ViewConfigurationChangedEvent, type ViewCursorStateChangedEvent, type ViewDecorationsChangedEvent, type ViewFlushedEvent, type ViewLinesChangedEvent, type ViewLinesDeletedEvent, type ViewLinesInsertedEvent, type ViewRevealRangeRequestEvent, type ViewScrollChangedEvent, type ViewThemeChangedEvent, type ViewTokensChangedEvent, type ViewZonesChangedEvent } from '../../../common/viewEvents.js';
import { ViewLine, type ViewLineInput, type ResolvedSemanticToken, type SemanticTokenSource } from './viewLine.js';
import { DomReadingContext } from './domReadingContext.js';
import { ViewLineOptions } from './viewLineOptions.js';
import { ViewLayer } from '../../view/viewLayer.js';
import { FloatHorizontalRange, HorizontalPosition, HorizontalRange, type IViewLines, LineVisibleRanges, type RestrictedRenderingContext, type VisibleRanges } from '../../view/renderingContext.js';
import { ViewPart } from '../../view/viewPart.js';
import { type ViewGpuContext } from '../../gpu/viewGpuContext.js';
import { type EditorLineRange, type TextMeasurer } from '../../../common/viewModel.js';

export interface ViewLinesOptions {
	readonly host: HTMLElement;
	readonly model: TextModel;
	readonly readVisualProjection: () => EditorVisualLineProjection;
	readonly readProjectionRevision: () => number;
	readonly isInputPending: () => boolean;
	readonly semanticTokenSource: SemanticTokenSource | undefined;
	readonly semanticHighlightingEnabled: (theme: IColorTheme) => boolean;
	readonly configuration: IEditorConfiguration;
	readonly themeType: ColorScheme;
	readonly tabSize: number;
	readonly textMeasurer: TextMeasurer;
	readonly viewGpuContext?: ViewGpuContext;
}

/** Projects text and semantic tokens into the generic virtualized ViewLayer. */
export class ViewLines extends ViewPart implements IViewLines {
	private readonly domNode: FastDomNode<HTMLDivElement>;
	private readonly model: TextModel;
	private readonly readVisualProjection: () => EditorVisualLineProjection;
	private readonly semanticTokenSource: SemanticTokenSource | undefined;
	private readonly semanticHighlightingEnabled: (theme: IColorTheme) => boolean;
	private readonly _visibleLines: ViewLayer<ViewLine>;
	private readonly viewGpuContext: ViewGpuContext | undefined;
	private readonly lineWidths: LineWidthIndex;
	private readonly textMeasurer: TextMeasurer;
	private _viewLineOptions: ViewLineOptions;
	private lastViewportData: ViewportData | undefined;
	private hadSelection = false;
	private decorationsChanged = false;
	private renderedDecorations: readonly ViewModelDecoration[] = [];
	private _maxLineWidth = 0;
	private contentRevision = 0;
	private readonly isInputPending: () => boolean;
	private horizontalRevealRequest: { readonly range: Range; readonly minimalReveal: boolean; readonly typing: boolean; readonly scrollType: ScrollType; readonly originScrollTop: number; readonly targetScrollTop: number; } | undefined;

	constructor(context: ViewContext, options: ViewLinesOptions) {
		super(context);
		this.model = options.model;
		this.isInputPending = options.isInputPending;
		this.readVisualProjection = options.readVisualProjection;
		this.semanticTokenSource = options.semanticTokenSource;
		this.semanticHighlightingEnabled = options.semanticHighlightingEnabled;
		this._viewLineOptions = new ViewLineOptions(options.configuration, options.themeType);
		if (!Number.isSafeInteger(options.tabSize) || options.tabSize < 1) throw new RangeError('Stanza view-line tab size must be a positive safe integer');
		this.viewGpuContext = options.viewGpuContext;
		this.textMeasurer = options.textMeasurer;
		const ownerWindow = options.host.ownerDocument.defaultView!;
		let nextWidthScan = 0;
		this.lineWidths = this._register(new LineWidthIndex(this.model, this.textMeasurer, {
			initialMeasurement: {
				// A comparison can open two large models at once. Refine their horizontal
				// extent as rows enter the viewport instead of scanning both during scroll.
				...(this.model.largeFile.tooLargeForTokenization || options.configuration.options.get(EditorOption.inDiffEditor)
					? { maximumMeasuredLineCount: 2_048 } : {}),
				schedule: callback => {
					// Keep the initial offscreen scan out of consecutive input
					// tasks. Delay each slice at most once so typing cannot starve
					// it. Newly visible and edited rows are measured directly.
					const delay = nextWidthScan - performance.now();
					if (delay <= 0) return runWhenWindowIdle(ownerWindow, callback, 250);
					const pending = new MutableDisposable<IDisposable>();
					pending.value = disposableTimeout(() => {
						pending.value = runWhenWindowIdle(ownerWindow, callback, 250);
					}, delay);
					return pending;
				},
			},
		}));
		this._register(this.lineWidths.onDidChange(() => {
			// During typing the frame already combines this estimate with the
			// rendered widths. Publishing twice also invalidates the viewport.
			if (!options.isInputPending()) this.publishLineWidth();
		}));
		this._register(this.model.onDidChangeContent(change => {
			if (!this.lineWidths.complete) nextWidthScan = performance.now() + 100;
			this.lineWidths.applyModelChange(change);
		}));
		this._visibleLines = this._register(new ViewLayer<ViewLine>({
			host: options.host,
			readVisualProjection: options.readVisualProjection,
			readProjectionRevision: options.readProjectionRevision,
			readContentRevision: () => this.contentRevision,
			lineRenderer: {
				createLines: lines => ViewLine.createLines(this.domNode.domNode, this._viewLineOptions, options.tabSize,
					lines.map(line => this.getLineInput(line))),
				getDomNode: line => line.getDomNode(),
				isDirty: line => line.isDirty,
				renderLine: (line, visualLine) => line.renderInput(this.getLineInput(visualLine)),
				layoutLine: (line, lineHeight) => {
					line.layoutLine(lineHeight);
				},
			},
		}));
		this.domNode = new FastDomNode(this._visibleLines.domNode);
		this._register(options.configuration.onDidChange(() => this._onOptionsMaybeChanged(options.configuration, this._context.theme.type)));
	}

	public override dispose(): void {
		super.dispose();
	}

	private _onOptionsMaybeChanged(configuration: IEditorConfiguration, themeType: ColorScheme): boolean {
		const next = new ViewLineOptions(configuration, themeType);
		if (this._viewLineOptions.equals(next)) return false;
		this._viewLineOptions = next;
		for (const line of this._visibleLines.renderedLines.values()) {
			line.onOptionsChanged(next);
		}
		this.contentRevision += 1;
		this.resetLineWidthCaches();
		return true;
	}

	public getDomNode(): FastDomNode<HTMLDivElement> {
		return this.domNode;
	}

	public clearRenderedLines(): void {
		this.lastViewportData = undefined;
		this._visibleLines.clear();
	}

	public renderText(viewportData: ViewportData): void {
		// Validate cached advances once, when the frame needs geometry.
		this._checkMonospaceFontAssumptions();
		this.renderRows(viewportData);
		this.updateLineWidths();
	}

	public renderRows(viewportData: ViewportData): void {
		this.lastViewportData = viewportData;
		this.hadSelection = viewportData.selections.some(selection => !selection.isEmpty());
		// Tokenization may republish identical bracket colors. Only changes
		// to the inline projection require re-rendering the underlying text.
		const decorations = viewportData.getDecorationsInViewport();
		if (this.decorationsChanged && !sameInlineDecorations(this.renderedDecorations, decorations)) {
			for (const group of [this.renderedDecorations, decorations]) {
				for (const { range } of group) {
					const start = Math.max(viewportData.startLineNumber, range.startLineNumber);
					const end = Math.min(viewportData.endLineNumber, range.endLineNumber);
					for (let i = start - 1; i < end; i++) this._visibleLines.renderedLines.get(i)?.onDecorationsChanged();
				}
			}
		}
		this.renderedDecorations = decorations;
		this.decorationsChanged = false;
		this._visibleLines.render(viewportData);
	}

	public render(context: RestrictedRenderingContext): void {
		this.renderText(context.viewportData);
	}

	public override onConfigurationChanged(event?: ViewConfigurationChangedEvent): boolean {
		if (event?.hasChanged(EditorOption.scrollBeyondLastColumn)) this.publishLineWidth();
		return this._onOptionsMaybeChanged(this._context.configuration, this._context.theme.type);
	}

	public override onCursorStateChanged(event?: ViewCursorStateChangedEvent): boolean {
		if (event && !this.hadSelection && event.selections.every(selection => selection.isEmpty())) return false;
		if (this._context.theme.value.getColor(editorSelectionForeground)) return this.invalidateContent();
		let changed = false;
		for (const line of this._visibleLines.renderedLines.values()) changed = line.onSelectionChanged() || changed;
		if (changed) this.onTokensChanged();
		return changed;
	}

	public override onDecorationsChanged(_event?: ViewDecorationsChangedEvent): boolean {
		this.decorationsChanged = true;
		this.contentRevision += 1;
		this._maxLineWidth = 0;
		return this._visibleLines.renderedLines.size > 0;
	}

	public override onFlushed(_event?: ViewFlushedEvent): boolean {
		return this.invalidateContent();
	}

	public override onLinesChanged(event?: ViewLinesChangedEvent): boolean {
		if (!event) return this.invalidateContent();
		this._visibleLines.acceptLineChange(this.model.version);
		this.lastViewportData = undefined;
		this._maxLineWidth = 0;
		this.contentRevision += 1;
		const start = event.fromLineNumber - 1;
		const rows = this._visibleLines.renderedLines;
		if (event.count <= rows.size) {
			for (let i = start; i < start + event.count; i++) rows.get(i)?.onContentChanged();
		} else {
			for (const [index, line] of rows) {
				if (index >= start && index < start + event.count) line.onContentChanged();
			}
		}
		return this._visibleLines.renderedLines.size > 0;
	}

	public override onLinesDeleted(_event?: ViewLinesDeletedEvent): boolean {
		return this.invalidateContent();
	}

	public override onLinesInserted(_event?: ViewLinesInsertedEvent): boolean {
		return this.invalidateContent();
	}

	public override onRevealRangeRequest(event: ViewRevealRangeRequestEvent): boolean {
		const range = revealRange(event);
		if (!range) return false;
		const projection = this.readVisualProjection();
		if (projection.modelVersion !== this.model.version) return false;
		// Cursor and ViewModel reveal requests already use view coordinates, including wrapping and folding.
		const layout = this._context.viewLayout;
		const viewport = layout.getFutureViewport();
		// Viewport rounds for painting; reveal decisions must preserve the precise scroll state.
		const viewportTop = layout.getScrollable().getFutureScrollPosition().scrollTop;
		const boxTop = layout.getVerticalOffsetForLineNumber(range.startLineNumber);
		const boxBottom = layout.getVerticalOffsetAfterLineNumber(range.endLineNumber);
		const viewportBottom = viewportTop + viewport.height;
		const outside = boxTop < viewportTop || boxBottom > viewportBottom;
		let scrollTop = viewportTop;
		if (boxBottom - boxTop > viewport.height) {
			scrollTop = boxTop;
		} else {
			switch (event.verticalType) {
				case VerticalRevealType.Center:
					scrollTop = (boxTop + boxBottom - viewport.height) / 2;
					break;
				case VerticalRevealType.CenterIfOutsideViewport:
					scrollTop = outside ? (boxTop + boxBottom - viewport.height) / 2 : viewportTop;
					break;
				case VerticalRevealType.Top:
					scrollTop = boxTop;
					break;
				case VerticalRevealType.Bottom:
					scrollTop = boxBottom - viewport.height;
					break;
				case VerticalRevealType.NearTop:
					scrollTop = boxTop - Math.max(5 * this._context.configuration.options.get(EditorOption.lineHeight), viewport.height * 0.2);
					break;
				case VerticalRevealType.NearTopIfOutsideViewport:
					scrollTop = outside ? boxTop - Math.max(5 * this._context.configuration.options.get(EditorOption.lineHeight), viewport.height * 0.2) : viewportTop;
					break;
				default:
					if (boxTop < viewportTop) scrollTop = boxTop;
					else if (boxBottom > viewportBottom) scrollTop = boxBottom - viewport.height;
			}
		}
		const next = layout.validateScrollPosition({ scrollTop });
		if (event.revealHorizontal) {
			if (range.startLineNumber !== range.endLineNumber) {
				this.horizontalRevealRequest = undefined;
				layout.setScrollPosition({ scrollTop: next.scrollTop, scrollLeft: 0 }, event.scrollType);
				return true;
			}
			this.horizontalRevealRequest = {
				range, minimalReveal: event.minimalReveal, scrollType: event.scrollType,
				typing: !event.minimalReveal && range.isEmpty() && this.isInputPending(),
				originScrollTop: layout.getCurrentScrollTop(), targetScrollTop: next.scrollTop,
			};
		} else {
			this.horizontalRevealRequest = undefined;
		}
		layout.setScrollPosition({ scrollTop: next.scrollTop }, event.scrollType);
		return true;
	}

	public override onScrollChanged(event: ViewScrollChangedEvent): boolean {
		const request = this.horizontalRevealRequest;
		if (request && (event.scrollLeftChanged || event.scrollTopChanged && (
			event.scrollTop < Math.min(request.originScrollTop, request.targetScrollTop)
			|| event.scrollTop > Math.max(request.originScrollTop, request.targetScrollTop)
		))) {
			// A restored viewport or outer MultiDiff scroll supersedes this reveal.
			// Its deferred text measurement must not move the new viewport later.
			this.horizontalRevealRequest = undefined;
		}
		return event.scrollLeftChanged || event.scrollTopChanged;
	}

	public override onThemeChanged(event: ViewThemeChangedEvent): boolean {
		this._onOptionsMaybeChanged(this._context.configuration, event.theme.colorScheme);
		return this.invalidateContent();
	}

	public override onZonesChanged(_event?: ViewZonesChangedEvent): boolean {
		return true;
	}

	public getPositionFromDOMInfo(spanNode: Node, offset: number): Position | null {
		if (!Number.isSafeInteger(offset) || offset < 0) return null;
		const row = this._getViewLineDomNode(isHTMLElement(spanNode) ? spanNode : spanNode.parentElement);
		if (!row) return null;
		const lineNumber = this._getLineNumberFor(row);
		const visualLineIndex = lineNumber - 1;
		const line = this._visibleLines.renderedLines.get(visualLineIndex);
		const visualLine = this.readVisualProjection().lineAt(visualLineIndex);
		if (!line || !visualLine) return null;
		const textElement = row.firstElementChild as HTMLElement | null;
		if (!textElement) return null;
		const part = textElement === spanNode
			? textElement.childNodes[offset] ?? textElement.childNodes[offset - 1]
			: directChildOf(textElement, spanNode);
		if (!part) return null;
		const partOffset = textElement === spanNode
			? part === textElement.childNodes[offset] ? 0 : part.textContent?.length ?? 0
			: Math.min(offset, part.textContent?.length ?? 0);
		const column = line.getColumnOfNodeOffset(part, partOffset);
		if (column < 1) return null;
		return new Position(lineNumber, column);
	}

	private _getViewLineDomNode(node: HTMLElement | null): HTMLElement | null {
		const row = node?.closest(`.${ViewLine.CLASS_NAME}`) as HTMLElement | null;
		return row && row.parentElement === this.domNode.domNode ? row : null;
	}

	private _getLineNumberFor(domNode: HTMLElement): number {
		const visualLineIndex = Number(domNode.dataset.lineIndex);
		if (!Number.isSafeInteger(visualLineIndex) || visualLineIndex < 0) throw new RangeError('View line DOM node has an invalid line index');
		return visualLineIndex + 1;
	}

	public getLineWidth(lineNumber: number): number {
		const line = this._visibleLines.renderedLines.get(lineNumber - 1);
		return line?.getWidth(line ? readingContext(line) : null) ?? this._maxLineWidth;
	}

	public resetLineWidthCaches(): void {
		for (const line of this._visibleLines.renderedLines.values()) line.resetCachedWidth();
		this._maxLineWidth = 0;
		this.lineWidths.refresh();
	}

	public updateLineWidths(): void {
		if (!this.lineWidths.complete) {
			// The rendered row already owns its projection. The width index skips
			// repeated logical rows in a wrapped range.
			const logicalLines: number[] = [];
			for (const line of this._visibleLines.renderedLines.values()) logicalLines.push(line.logicalLineIndex);
			this.lineWidths.observeLines(logicalLines);
		}
		// Rows share their layer's transform. Read its scale once per pass instead
		// of remeasuring a row rectangle for every newly visible text span.
		let context: DomReadingContext | null = null;
		for (const line of this._visibleLines.renderedLines.values()) {
			if (!line.getWidthIsFast()) {
				context ??= new DomReadingContext(this.domNode.domNode, this.domNode.domNode);
			}
			this._ensureMaxLineWidth(line.getWidth(context));
		}
		this.publishLineWidth();
	}

	private publishLineWidth(): void {
		const options = this._context.configuration.options;
		const layout = options.get(EditorOption.layoutInfo);
		// Scroll dimensions include the fixed gutter and minimap. The caret
		// can only use the text area, even on the longest line in the model.
		const width = options.get(EditorOption.wrappingInfo).wrappingColumn > 0 ? 0 : Math.ceil(
			layout.width - layout.contentWidth + layout.verticalScrollbarWidth
			+ Math.max(this.lineWidths.maximumLineWidth, this._maxLineWidth)
			+ this.textMeasurer.horizontalPadding + this.extraHorizontalSpace(),
		);
		// The bounded model scan estimates unseen rows. Rendered widths include
		// injected text and styled spans and must survive later estimate updates.
		this._context.viewLayout.setMaxLineWidth(width);
	}

	private extraHorizontalSpace(): number {
		const options = this._context.configuration.options;
		return options.get(EditorOption.scrollBeyondLastColumn) * options.get(EditorOption.fontInfo).typicalHalfwidthCharacterWidth;
	}

	public linesVisibleRangesForRange(range: Range, includeNewLines: boolean): LineVisibleRanges[] | null {
		const originalEndLineNumber = range.endLineNumber;
		const renderedLineRange = this._visibleLines.renderedLineRange;
		if (renderedLineRange.endLineIndexExclusive <= renderedLineRange.startLineIndex) return null;
		const visibleRange = Range.intersectRanges(range, new Range(
			renderedLineRange.startLineIndex + 1,
			1,
			renderedLineRange.endLineIndexExclusive,
			this._context.viewModel.getLineMaxColumn(renderedLineRange.endLineIndexExclusive),
		));
		if (!visibleRange) return null;
		const result: LineVisibleRanges[] = [];
		// Match offscreen selection geometry after font metrics change. A width
		// captured during construction would create false corners at viewport edges.
		const newlineWidth = includeNewLines ? this.textMeasurer.measureLineWidth(' ') : 0;
		let nextModelLineNumber = includeNewLines
			? this._context.viewModel.coordinatesConverter.convertViewPositionToModelPosition(new Position(visibleRange.startLineNumber, 1)).lineNumber
			: 0;
		for (let lineNumber = visibleRange.startLineNumber; lineNumber <= visibleRange.endLineNumber; lineNumber += 1) {
			const currentModelLineNumber = nextModelLineNumber;
			if (includeNewLines && lineNumber < originalEndLineNumber) {
				nextModelLineNumber = this._context.viewModel.coordinatesConverter.convertViewPositionToModelPosition(new Position(lineNumber + 1, 1)).lineNumber;
			}
			if (this.isGpuLine(lineNumber)) continue;
			const startColumn = lineNumber === visibleRange.startLineNumber ? visibleRange.startColumn : 1;
			const continuesInNextLine = lineNumber !== originalEndLineNumber;
			const endColumn = continuesInNextLine ? this._context.viewModel.getLineMaxColumn(lineNumber) : visibleRange.endColumn;
			const visibleRanges = this._visibleRangesForLineRange(lineNumber, startColumn, endColumn);
			if (!visibleRanges) continue;
			const lineRanges = visibleRanges.ranges.map(range => new FloatHorizontalRange(range.left, range.width));
			if (includeNewLines && lineNumber < originalEndLineNumber) {
				const lastRange = lineRanges[lineRanges.length - 1];
				if (lastRange && currentModelLineNumber !== nextModelLineNumber) {
					lastRange.width += newlineWidth;
					if (this._lineIsRenderedRTL(lineNumber)) lastRange.left -= newlineWidth;
				}
			}
			result.push(new LineVisibleRanges(
				visibleRanges.outsideRenderedLine,
				lineNumber,
				HorizontalRange.from(lineRanges),
				continuesInNextLine,
			));
		}
		return result.length > 0 ? result : null;
	}

	private _visibleRangesForLineRange(lineNumber: number, startColumn: number, endColumn: number): VisibleRanges | null {
		const line = this._visibleLines.renderedLines.get(lineNumber - 1);
		if (!line) return null;
		return line.getVisibleRangesForRange(lineNumber, startColumn, endColumn, readingContext(line));
	}

	private _lineIsRenderedRTL(lineNumber: number): boolean {
		return this._visibleLines.renderedLines.get(lineNumber - 1)?.isRenderedRTL() ?? false;
	}

	public visibleRangeForPosition(position: Position): HorizontalPosition | null {
		// After invalidation the retained DOM still describes the previous text.
		// Let reveal use current model metrics until renderText installs the new rows.
		if (!this.lastViewportData || this.isGpuLine(position.lineNumber)) return null;
		const visibleRanges = this._visibleRangesForLineRange(position.lineNumber, position.column, position.column);
		if (!visibleRanges) return null;
		const left = visibleRanges.ranges[0]?.left;
		return left === undefined ? null : new HorizontalPosition(visibleRanges.outsideRenderedLine, left);
	}

	/** Reprojects semantic tokens without rebuilding the visible row window. */
	public override onTokensChanged(event?: ViewTokensChangedEvent): boolean {
		// Events invalidate retained rows; only the render pass writes text. This
		// also lets several token/decorations updates share one frame snapshot.
		const rows = this._visibleLines.renderedLines;
		const range = event?.ranges.length === 1 ? event.ranges[0] : undefined;
		if (range && range.fromLineNumber === range.toLineNumber) {
			const line = rows.get(range.fromLineNumber - 1);
			if (!line) return false;
			line.onTokensChanged();
		} else {
			let changed = false;
			for (const [lineIndex, line] of rows) {
				if (event && !event.ranges.some(range => lineIndex + 1 >= range.fromLineNumber && lineIndex + 1 <= range.toLineNumber)) continue;
				line.onTokensChanged();
				changed = true;
			}
			if (event && !changed) return false;
		}
		this.contentRevision += 1;
		return true;
	}

	private invalidateContent(): boolean {
		this.contentRevision += 1;
		this.lastViewportData = undefined;
		for (const line of this._visibleLines.renderedLines.values()) line.onContentChanged();
		this._maxLineWidth = 0;
		return this._visibleLines.renderedLines.size > 0;
	}

	private isGpuLine(lineNumber: number): boolean {
		const viewportData = this.lastViewportData;
		return this._viewLineOptions.useGpu && !!this.viewGpuContext && !!viewportData && lineNumber >= viewportData.startLineNumber && lineNumber <= viewportData.endLineNumber
			&& this.viewGpuContext.canRender(this._viewLineOptions, viewportData, lineNumber);
	}

	private _checkMonospaceFontAssumptions(): void {
		let invalid = false;
		for (const line of this._visibleLines.renderedLines.values()) {
			if (!line.needsMonospaceFontCheck() || line.monospaceAssumptionsAreValid()) continue;
			line.onMonospaceAssumptionsInvalidated();
			invalid = true;
		}
		if (invalid) {
			this.onTokensChanged();
			this.setShouldRender();
		}
	}

	private _ensureMaxLineWidth(lineWidth: number): void {
		if (!Number.isFinite(lineWidth) || lineWidth < 0) throw new RangeError('View line width must be finite and non-negative');
		this._maxLineWidth = Math.max(this._maxLineWidth, lineWidth);
	}

	private resolveSemanticTokensForLine(visualLine: EditorVisualLine): readonly ResolvedSemanticToken[] {
		return this.semanticTokenSource?.getLineTokens(visualLine.logicalLineIndex) ?? [];
	}

	private getLineInput(visualLine: EditorVisualLine): ViewLineInput {
		const viewLineNumber = visualLine.visualLineIndex + 1;
		if (this.isGpuLine(viewLineNumber)) {
			return { visualLine, gpu: true, text: '', tokens: [], decorations: [] };
		}
		const tokens = this.resolveSemanticTokensForLine(visualLine);
		const lineData = this.lastViewportData!.getViewLineRenderingData(viewLineNumber);
		const inlineDecorations = [...lineData.inlineDecorations];
		if (this.hadSelection && this._context.theme.value.getColor(editorSelectionForeground)) {
			const lineRange = new Range(viewLineNumber, 1, viewLineNumber, lineData.content.length + 1);
			for (const state of this._context.viewModel.getCursorStates()) {
				const selectedRange = Range.intersectRanges(lineRange, state.viewState.selection);
				if (selectedRange && !selectedRange.isEmpty()) {
					inlineDecorations.push(new InlineDecoration(selectedRange, 'stanza-editor-selected-text', InlineDecorationType.Regular));
				}
			}
		}
		const projected = projectSemanticTokens(tokens, visualLine);
		// Avoid resolving configuration layers for syntax-only rows.
		const styled = projected.some(token => token.semanticType) && this.semanticHighlightingEnabled(this._context.theme.value)
			? projected.map(token => token.semanticType ? {
				...token, syntaxPresentation: resolveSemanticTokenPresentation(token, this._context.theme.value, true),
			} : token) : projected;
		return { visualLine, gpu: false, text: lineData.content, tokens: styled, decorations: inlineDecorations };
	}

	public applyHorizontalReveal(viewportData: ViewportData, gpu: IViewLines | undefined): void {
		const request = this.horizontalRevealRequest;
		if (!request) return;
		const visualLineNumber = request.range.startLineNumber;
		if (visualLineNumber < viewportData.startLineNumber || visualLineNumber > viewportData.endLineNumber) return;
		// GPU rows intentionally have empty DOM glyphs. Both renderers have
		// finished this frame, including any GPU fallback to DOM.
		const ranges = this.isGpuLine(visualLineNumber)
			? gpu?.linesVisibleRangesForRange(request.range, false)?.[0]?.ranges
			: this._visibleRangesForLineRange(visualLineNumber, request.range.startColumn, request.range.endColumn)?.ranges;
		if (!ranges?.length) return;
		this.horizontalRevealRequest = undefined;
		let boxStart = Math.min(...ranges.map(range => range.left));
		let boxEnd = Math.max(...ranges.map(range => range.left + range.width));
		if (!request.minimalReveal) {
			boxStart = Math.max(0, boxStart - 30);
			boxEnd += this._context.configuration.options.get(EditorOption.revealHorizontalRightPadding);
		}
		const viewport = this._context.viewLayout.getCurrentViewport();
		// Measured ranges start at the text origin. The outer viewport also
		// includes the fixed gutter and minimap, which cannot show the caret.
		const layout = this._context.configuration.options.get(EditorOption.layoutInfo);
		const viewportEnd = viewport.left + Math.max(0, layout.contentWidth - layout.verticalScrollbarWidth - this.textMeasurer.contentLeftPadding);
		let scrollLeft = viewport.left;
		if (boxStart < viewport.left) scrollLeft = boxStart;
		else if (boxEnd > viewportEnd) {
			const width = viewportEnd - viewport.left;
			scrollLeft = boxEnd - width;
			// Leave some room for the next characters instead of moving every
			// visible row for each keystroke. Never scroll past the caret's left padding.
			if (request.typing && boxStart > scrollLeft) {
				scrollLeft = Math.min(boxStart, scrollLeft + Math.min(this.extraHorizontalSpace(), Math.floor(width / 5)));
			}
		}
		this._context.viewLayout.setScrollPosition({ scrollLeft }, request.scrollType);
	}
}

function sameInlineDecorations(previous: readonly ViewModelDecoration[], current: readonly ViewModelDecoration[]): boolean {
	return previous.length === current.length && previous.every(({ range, options: a }, i) => {
		const { range: next, options: b } = current[i]!;
		// Injected text also affects the line mapping and may carry its own
		// inline styles. Leave those updates on the full invalidation path.
		return !a.before && !a.after && !b.before && !b.after && range.equalsRange(next)
			&& a.inlineClassName === b.inlineClassName && a.inlineClassNameAffectsLetterSpacing === b.inlineClassNameAffectsLetterSpacing
			&& a.beforeContentClassName === b.beforeContentClassName && a.afterContentClassName === b.afterContentClassName
			&& a.affectsFont === b.affectsFont;
	});
}

function revealRange(event: ViewRevealRangeRequestEvent): Range | null {
	if (event.range) return event.range;
	const selections = event.selections;
	if (!selections || selections.length === 0) return null;
	return selections.slice(1).reduce((range, selection) => Range.plusRange(range, selection), Range.lift(selections[0]));
}

function readingContext(line: ViewLine): DomReadingContext {
	const row = line.getDomNode();
	const textElement = row.firstElementChild;
	if (!isHTMLElement(textElement)) throw new Error('Rendered view line has no text element');
	return new DomReadingContext(row, textElement);
}

function directChildOf(parent: HTMLElement, descendant: Node): Node | null {
	let current: Node | null = descendant;
	while (current && current.parentElement !== parent) current = current.parentElement;
	return current?.parentElement === parent ? current : null;
}

const EMPTY_LINE_INDEXES: ReadonlySet<number> = new Set();

function projectSemanticTokens(tokens: readonly ResolvedSemanticToken[], line: EditorVisualLine): readonly ResolvedSemanticToken[] {
	const data = line.projectionData;
	if (!data) return clipSemanticTokens(tokens, line.startColumn, line.endColumn);
	const outputLineIndex = line.outputLineIndex!;
	return tokens.flatMap(token => {
		// Split at injections so hints retain their own styling even inside a token.
		// The projection owner handles wrapping and continuation indentation.
		const boundaries = [token.startColumn, ...(data.injectionOffsets ?? []).filter(offset => offset > token.startColumn && offset < token.endColumn), token.endColumn];
		const projected: ResolvedSemanticToken[] = [];
		for (let index = 0; index + 1 < boundaries.length; index++) {
			const start = data.translateToOutputPosition(boundaries[index]!, PositionAffinity.Right);
			const end = data.translateToOutputPosition(boundaries[index + 1]!, PositionAffinity.Left);
			if (outputLineIndex < start.outputLineIndex || outputLineIndex > end.outputLineIndex) continue;
			const startColumn = outputLineIndex === start.outputLineIndex ? start.outputOffset : data.getMinOutputOffset(outputLineIndex);
			const endColumn = outputLineIndex === end.outputLineIndex ? end.outputOffset : data.getMaxOutputOffset(outputLineIndex);
			if (endColumn > startColumn) projected.push({ ...token, startColumn, endColumn });
		}
		return projected;
	});
}

function clipSemanticTokens(tokens: readonly ResolvedSemanticToken[], startColumn: number, endColumn: number): readonly ResolvedSemanticToken[] {
	if (startColumn === 0 && (!tokens.length || tokens[tokens.length - 1]!.endColumn <= endColumn)) return tokens;
	return Object.freeze(tokens.flatMap(token => {
		const start = Math.max(token.startColumn, startColumn);
		const end = Math.min(token.endColumn, endColumn);
		if (end <= start) return [];
		return [Object.freeze({
			startColumn: start - startColumn,
			endColumn: end - startColumn,
			presentation: token.presentation,
			...(token.modifiers && token.modifiers.length > 0 ? { modifiers: token.modifiers } : {}),
			...(token.syntaxPresentation === undefined ? {} : { syntaxPresentation: token.syntaxPresentation }),
			...(token.semanticType === undefined ? {} : { semanticType: token.semanticType, semanticModifiers: token.semanticModifiers, semanticLanguage: token.semanticLanguage }),
		})];
	}));
}


interface AffectedLineGroup {
	readonly oldStartLineIndex: number;
	oldEndLineIndex: number;
	lineDelta: number;
}

interface MeasuredLineGroup extends AffectedLineGroup {
	readonly newWidths: readonly number[];
}

/** Schedules a later, cancellable portion of an initial line-width scan. */
export type LineWidthMeasurementScheduler = (callback: () => void) => IDisposable;

/**
 * Controls a non-blocking initial width scan for a large, non-wrapped model.
 *
 * The synchronous first slice supplies a deterministic lower bound immediately.
 * Later slices monotonically refine it, and `onDidChange` fires whenever that
 * bound changes or the scan has to restart after an edit.
 */
export interface LineWidthInitialMeasurementOptions {
	readonly initialLineCount?: number;
	readonly linesPerSlice?: number;
	/** Optional startup scan cap; later visible lines are measured on demand. */
	readonly maximumMeasuredLineCount?: number;
	readonly schedule: LineWidthMeasurementScheduler;
}

export interface LineWidthIndexOptions {
	readonly initialMeasurement?: LineWidthInitialMeasurementOptions;
}

interface ResolvedInitialMeasurement {
	readonly initialLineCount: number;
	readonly linesPerSlice: number;
	readonly maximumMeasuredLineCount: number;
	readonly schedule: LineWidthMeasurementScheduler;
}

/** Text-layer width estimates for model lines not yet measured in the DOM. */
export class LineWidthIndex extends Disposable {
	private widths: number[] = [];
	private readonly widthCounts = new Map<number, number>();
	private readonly changeEmitter = this._register(new Emitter<void>());
	private readonly pendingMeasurement = this._register(new MutableDisposable<IDisposable>());
	private readonly observedWidths = new Map<number, number>();
	private readonly initialMeasurement: ResolvedInitialMeasurement | undefined;
	private maximumWidth = 0;
	private nextLineIndex = 0;
	private scanVersion = 0;

	constructor(
		private readonly model: TextModel,
		private readonly measurer: TextMeasurer,
		options: LineWidthIndexOptions = {},
	) {
		super();
		this.initialMeasurement = readInitialMeasurement(options.initialMeasurement);
		if (this.initialMeasurement) this.startInitialMeasurement();
		else this.rebuild();
	}

	readonly onDidChange: Event<void> = this.changeEmitter.event;

	get maximumLineWidth(): number {
		return this.maximumWidth;
	}

	/** Whether every current model line has been included in the width index. */
	get complete(): boolean {
		return this.nextLineIndex >= this.model.lineCount;
	}

	/** Rebuilds with this index's configured initial-measurement policy. */
	refresh(): void {
		if (this.initialMeasurement) this.startInitialMeasurement();
		else this.rebuild();
	}

	rebuild(): void {
		this.pendingMeasurement.clear();
		const previousMaximum = this.maximumWidth;
		this.widths = [];
		this.widthCounts.clear();
		this.observedWidths.clear();
		this.maximumWidth = 0;
		for (let lineIndex = 0; lineIndex < this.model.lineCount; lineIndex++) {
			const width = this.measure(lineIndex);
			this.widths.push(width);
			this.addWidth(width);
		}
		this.nextLineIndex = this.model.lineCount;
		this.scanVersion = this.model.version;
		if (this.maximumWidth !== previousMaximum) this.changeEmitter.fire();
	}

	applyModelChange(change: TextModelChange): void {
		const previousMaximum = this.maximumWidth;
		const edit = change.changes.length === 1 ? change.changes[0] : undefined;
		if (edit && edit.range.startLineNumber === edit.range.endLineNumber && !edit.text.includes('\n')
			&& this.scanVersion + 1 === change.version && change.version === this.model.version) {
			this.updateMeasuredLine(edit.range.startLineNumber - 1);
			this.finishChange(previousMaximum);
			return;
		}
		const groups = groupAffectedLines(change);
		if (this.initialMeasurement && (!this.complete || this.observedWidths.size)) {
			// Keep the scheduled scan and already measured rows while typing.
			// Structural edits can shift both the prefix and sparse observations.
			if (this.scanVersion + 1 !== change.version || change.version !== this.model.version
				|| groups.some(group => group.lineDelta !== 0 || group.oldStartLineIndex !== group.oldEndLineIndex)) {
				this.startInitialMeasurement();
				return;
			}
			for (const group of groups) this.updateMeasuredLine(group.oldStartLineIndex);
			this.finishChange(previousMaximum);
			return;
		}
		let cumulativeLineDelta = 0;
		const measured: MeasuredLineGroup[] = [];
		for (const group of groups) {
			const oldLineCount =
				group.oldEndLineIndex - group.oldStartLineIndex + 1;
			const newLineCount = oldLineCount + group.lineDelta;
			const newStartLineIndex =
				group.oldStartLineIndex + cumulativeLineDelta;
			const newWidths = Array.from(
				{ length: newLineCount },
				(_, index) => this.measure(newStartLineIndex + index),
			);
			measured.push({ ...group, newWidths });
			cumulativeLineDelta += group.lineDelta;
		}

		for (let index = measured.length - 1; index >= 0; index--) {
			const group = measured[index];
			if (!group) continue;
			const oldLineCount =
				group.oldEndLineIndex - group.oldStartLineIndex + 1;
			const removed = this.widths.splice(
				group.oldStartLineIndex,
				oldLineCount,
				...group.newWidths,
			);
			for (const width of removed) this.removeWidth(width);
			for (const width of group.newWidths) this.addWidth(width);
		}

		if (this.widths.length !== this.model.lineCount) {
			this.rebuild();
			return;
		}
		this.nextLineIndex = this.model.lineCount;
		this.finishChange(previousMaximum);
	}

	private updateMeasuredLine(index: number): void {
		const oldWidth = index < this.nextLineIndex ? this.widths[index] : this.observedWidths.get(index);
		if (oldWidth === undefined) return;
		const width = this.measure(index);
		if (index < this.nextLineIndex) this.widths[index] = width;
		else this.observedWidths.set(index, width);
		this.removeWidth(oldWidth);
		this.addWidth(width);
	}

	private finishChange(previousMaximum: number): void {
		if (!this.widthCounts.has(this.maximumWidth)) {
			this.maximumWidth = 0;
			for (const width of this.widthCounts.keys()) {
				this.maximumWidth = Math.max(this.maximumWidth, width);
			}
		}
		this.scanVersion = this.model.version;
		if (this.maximumWidth !== previousMaximum) this.changeEmitter.fire();
	}

	/** Measures newly visible lines that lie beyond a bounded initial scan. */
	observeLines(lineIndexes: readonly number[]): void {
		const previousMaximum = this.maximumWidth;
		for (const lineIndex of lineIndexes) {
			if (!Number.isSafeInteger(lineIndex) || lineIndex < 0 || lineIndex >= this.model.lineCount) {
				throw new RangeError('Observed Stanza line index is outside the text model');
			}
			if (lineIndex < this.nextLineIndex || this.observedWidths.has(lineIndex)) continue;
			const width = this.measure(lineIndex);
			this.observedWidths.set(lineIndex, width);
			this.addWidth(width);
		}
		if (this.maximumWidth !== previousMaximum) this.changeEmitter.fire();
	}

	private startInitialMeasurement(): void {
		const options = this.initialMeasurement;
		if (!options) return;
		const previousMaximum = this.maximumWidth;
		this.pendingMeasurement.clear();
		this.widths = [];
		this.widthCounts.clear();
		this.observedWidths.clear();
		this.maximumWidth = 0;
		this.nextLineIndex = 0;
		this.scanVersion = this.model.version;
		this.measureNextSlice(options.initialLineCount);
		if (this.maximumWidth !== previousMaximum) this.changeEmitter.fire();
		this.scheduleNextSlice();
	}

	private scheduleNextSlice(): void {
		const options = this.initialMeasurement;
		if (!options || this.nextLineIndex >= this.initialScanLineCount) return;
		this.pendingMeasurement.value = options.schedule(() => {
			this.pendingMeasurement.clear();
			if (this.scanVersion !== this.model.version) {
				this.startInitialMeasurement();
				return;
			}
			const previousMaximum = this.maximumWidth;
			this.measureNextSlice(options.linesPerSlice);
			if (this.maximumWidth !== previousMaximum) this.changeEmitter.fire();
			this.scheduleNextSlice();
		});
	}

	private measureNextSlice(lineCount: number): void {
		const endLineIndex = Math.min(this.initialScanLineCount, this.nextLineIndex + lineCount);
		for (; this.nextLineIndex < endLineIndex; this.nextLineIndex += 1) {
			const observed = this.observedWidths.get(this.nextLineIndex);
			if (observed !== undefined) {
				this.observedWidths.delete(this.nextLineIndex);
				this.widths.push(observed);
			} else {
				const width = this.measure(this.nextLineIndex);
				this.widths.push(width);
				this.addWidth(width);
			}
		}
	}

	private get initialScanLineCount(): number {
		return Math.min(this.model.lineCount, this.initialMeasurement?.maximumMeasuredLineCount ?? this.model.lineCount);
	}

	private measure(lineIndex: number): number {
		const width = this.measurer.measureLineWidth(
			this.model.getLineContent((lineIndex) + 1),
		);
		if (!Number.isFinite(width) || width < 0) {
			throw new RangeError('Stanza line width must be finite and non-negative');
		}
		return width;
	}

	private addWidth(width: number): void {
		this.widthCounts.set(width, (this.widthCounts.get(width) ?? 0) + 1);
		this.maximumWidth = Math.max(this.maximumWidth, width);
	}

	private removeWidth(width: number): void {
		const count = this.widthCounts.get(width);
		if (count === undefined) {
			throw new Error('Stanza line width index is inconsistent');
		}
		if (count === 1) this.widthCounts.delete(width);
		else this.widthCounts.set(width, count - 1);
	}
}

function readInitialMeasurement(value: LineWidthInitialMeasurementOptions | undefined): ResolvedInitialMeasurement | undefined {
	if (value === undefined) return undefined;
	if (!value || typeof value.schedule !== 'function') {
		throw new TypeError('Stanza initial line measurement requires a scheduler');
	}
	const initialLineCount = value.initialLineCount ?? 512;
	const linesPerSlice = value.linesPerSlice ?? initialLineCount;
	const maximumMeasuredLineCount = value.maximumMeasuredLineCount ?? Number.MAX_SAFE_INTEGER;
	if (!Number.isSafeInteger(initialLineCount) || initialLineCount <= 0) {
		throw new RangeError('Stanza initial line measurement count must be a positive safe integer');
	}
	if (!Number.isSafeInteger(linesPerSlice) || linesPerSlice <= 0) {
		throw new RangeError('Stanza line measurement slice size must be a positive safe integer');
	}
	if (!Number.isSafeInteger(maximumMeasuredLineCount) || maximumMeasuredLineCount <= 0) {
		throw new RangeError('Stanza maximum initial line measurement count must be a positive safe integer');
	}
	return Object.freeze({ initialLineCount: Math.min(initialLineCount, maximumMeasuredLineCount), linesPerSlice, maximumMeasuredLineCount, schedule: value.schedule });
}

function groupAffectedLines(
	change: TextModelChange,
): AffectedLineGroup[] {
	const effects = change.changes
		.map((contentChange) => ({
			oldStartLineIndex: contentChange.range.startLineNumber - 1,
			oldEndLineIndex: contentChange.range.endLineNumber - 1,
			lineDelta:
				lineFeedCount(contentChange.text) -
				(
					contentChange.range.getEndPosition().lineNumber -
					contentChange.range.getStartPosition().lineNumber
				),
		}))
		.sort((left, right) =>
			left.oldStartLineIndex - right.oldStartLineIndex ||
			left.oldEndLineIndex - right.oldEndLineIndex);
	const groups: AffectedLineGroup[] = [];
	for (const effect of effects) {
		const previous = groups.at(-1);
		if (
			previous &&
			effect.oldStartLineIndex <= previous.oldEndLineIndex
		) {
			previous.oldEndLineIndex = Math.max(
				previous.oldEndLineIndex,
				effect.oldEndLineIndex,
			);
			previous.lineDelta += effect.lineDelta;
		} else {
			groups.push({ ...effect });
		}
	}
	return groups;
}

function lineFeedCount(text: string): number {
	let count = 0;
	for (let index = 0; index < text.length; index++) {
		if (text.charCodeAt(index) === CharCode.LineFeed) count++;
	}
	return count;
}

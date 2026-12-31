import './minimap.css';
import { MinimapTokensColorTracker } from '../../../common/viewModel/minimapTokensColorTracker.js';
import { TokenizationRegistry } from '../../../common/languages.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { FastDomNode } from '../../../../base/browser/fastDomNode.js';
import { GlobalPointerMoveMonitor } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { isFullWidthCharacter } from '../../../../base/common/strings.js';
import { Color } from '../../../../base/common/color.js';
import { resolveSemanticTokenPresentation } from '../../../common/services/semanticTokensStyling.js';
import { type IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { editorBackground, editorForeground } from '../../../../platform/theme/common/colors/editorColors.js';
import { RGBA8 } from '../../../common/core/misc/rgba.js';
import { MinimapCharRendererFactory } from './minimapCharRendererFactory.js';
import { Constants } from './minimapCharSheet.js';
import { type EditorMinimapLayoutInfo, EditorOption, RenderMinimap } from '../../../common/config/editorOptions.js';
import { type TextModel } from '../../../common/model/textModel.js';
import { type SemanticTokenSource } from '../../../common/tokens/languageTokens.js';
import { type EditorVisualLineProjection } from '../../../common/viewModel/modelLineProjection.js';
import { type EditorViewportLayout } from '../../../common/viewLayout/viewLayout.js';
import { type RestrictedRenderingContext } from '../../view/renderingContext.js';
import { ViewPart, PartFingerprint, PartFingerprints } from '../../view/viewPart.js';
import { type ViewContext } from '../../../common/viewModel/viewContext.js';
import { Range } from '../../../common/core/range.js';
import { CursorColumns } from '../../../common/core/cursorColumns.js';
import { MinimapPosition, MinimapSectionHeaderStyle } from '../../../common/model.js';
import { type EditorScrollPosition } from '../../../common/viewModel.js';
import type * as viewEvents from '../../../common/viewEvents.js';

export interface MinimapOptions {
	readonly host: HTMLElement;
	readonly model: TextModel;
	readonly semanticTokenSource?: SemanticTokenSource;
	readonly semanticHighlightingEnabled: (theme: IColorTheme) => boolean;
	readonly readLayout: () => EditorViewportLayout;
	readonly readVisualProjection: () => EditorVisualLineProjection;
	readonly readProjectionRevision: () => number;
	readonly requestRender: () => void;
	readonly scrollTo: (position: EditorScrollPosition) => void;
}

/** Owns the document overview canvas, viewport indicator, markers, and pointer navigation. */
export class Minimap extends ViewPart {
	private readonly domNode: HTMLDivElement;
	private readonly root: FastDomNode<HTMLDivElement>;
	private readonly canvas: HTMLCanvasElement;
	private readonly slider: HTMLDivElement;
	private readonly drag = this._register(new GlobalPointerMoveMonitor());
	private dragOffset = 0;
	private contentHeight = 0;
	private sliderHeight = 0;
	private sliderTop = 0;
	private rasterKey: string | undefined;
	private rasterDirty = true;
	private dirtyFrom = Infinity;
	private dirtyTo = 0;
	private canPatchRows = false;
	private rasterVersion: number | undefined;
	private projectionRevision: number | undefined;
	private repaintDue = false;
	private readonly repaint = this._register(new RunOnceScheduler(() => {
		this.repaintDue = true;
		this.setShouldRender();
		this.source.requestRender();
	}, 16));
	private readonly scrolling = this._register(new RunOnceScheduler(() => {
		this.domNode.classList.remove('stanza-editor-minimap-scrolling');
	}, 500));

	constructor(context: ViewContext, private readonly source: MinimapOptions) {
		super(context);
		this.domNode = h(source.host.ownerDocument, 'div');
		this.root = new FastDomNode(this.domNode);
		this.domNode.className = 'minimap';
		this.root.setPosition('absolute');
		this.domNode.setAttribute('role', 'presentation');
		this.domNode.setAttribute('aria-hidden', 'true');
		PartFingerprints.write(this.domNode, PartFingerprint.Minimap);
		this.canvas = h(source.host.ownerDocument, 'canvas');
		this.canvas.style.position = 'absolute';
		this.canvas.style.left = '0';
		this.slider = h(source.host.ownerDocument, 'div');
		this.slider.className = 'stanza-editor-minimap-slider';
		this.slider.setAttribute('aria-hidden', 'true');
		this.domNode.append(this.canvas, this.slider);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(MinimapTokensColorTracker.getInstance().onDidChange(() => this.invalidateRaster()));
		this._register(addDisposableListener(this.domNode, 'pointerdown', event => {
			if (event.button !== 0 || this.drag.isMonitoring()) return;
			const localY = event.clientY - this.domNode.getBoundingClientRect().top;
			this.dragOffset = localY >= this.sliderTop && localY <= this.sliderTop + this.sliderHeight
				? localY - this.sliderTop
				: this.sliderHeight / 2;
			this.domNode.classList.add('stanza-editor-minimap-dragging');
			this.drag.startMonitoring(this.domNode, event.pointerId, event.buttons,
				next => this.moveTo(next.clientY),
				() => this.domNode.classList.remove('stanza-editor-minimap-dragging'),
				event.pointerType);
			this.moveTo(event.clientY);
			event.preventDefault();
		}));
	}

	public getDomNode(): FastDomNode<HTMLElement> {
		return this.root;
	}

	public override onConfigurationChanged(event: viewEvents.ViewConfigurationChangedEvent): boolean {
		if (event.hasChanged(EditorOption.minimap) || event.hasChanged(EditorOption.fontInfo) || event.hasChanged(EditorOption.lineHeight) || event.hasChanged(EditorOption.padding)) {
			this.invalidateRaster();
		}
		return true;
	}

	public override onFlushed(): boolean { return this.invalidateRaster(); }
	public override onLinesChanged(event: viewEvents.ViewLinesChangedEvent): boolean {
		return this.invalidateRows(event.fromLineNumber, event.fromLineNumber + event.count - 1);
	}
	public override onLinesInserted(): boolean { return this.invalidateRaster(); }
	public override onLinesDeleted(): boolean { return this.invalidateRaster(); }
	public override onScrollChanged(event: viewEvents.ViewScrollChangedEvent): boolean {
		if (event.scrollTopChanged && this._context.configuration.options.get(EditorOption.minimap).autohide === 'scroll') {
			this.domNode.classList.add('stanza-editor-minimap-scrolling');
			this.scrolling.schedule();
		}
		return event.scrollTopChanged || event.scrollLeftChanged || event.scrollHeightChanged || event.scrollWidthChanged;
	}
	public override onLineMappingChanged(): boolean { return this.invalidateRaster(); }
	public override onTokensChanged(event?: viewEvents.ViewTokensChangedEvent): boolean {
		if (!event) return this.invalidateRaster();
		for (const range of event.ranges) this.invalidateRows(range.fromLineNumber, range.toLineNumber);
		return event.ranges.length > 0;
	}
	public override onTokensColorsChanged(): boolean { return this.invalidateRaster(); }
	public override onThemeChanged(): boolean { return this.invalidateRaster(); }
	public override onDecorationsChanged(event: viewEvents.ViewDecorationsChangedEvent): boolean {
		return event.affectsMinimap ? this.invalidateRaster() : false;
	}

	render(context: RestrictedRenderingContext): void {
		const geometry = this._context.configuration.options.get(EditorOption.layoutInfo).minimap;
		const minimap = this._context.configuration.options.get(EditorOption.minimap);
		this.domNode.classList.toggle('stanza-editor-minimap-autohide', minimap.autohide !== 'none');
		this.domNode.classList.toggle('stanza-editor-minimap-show-on-hover', minimap.autohide === 'mouseover');
		const padding = this._context.configuration.options.get(EditorOption.padding);
		const scrollbar = this._context.configuration.options.get(EditorOption.scrollbar);
		const visible = minimap.enabled && geometry.renderMinimap !== RenderMinimap.None && geometry.minimapWidth > 0 && context.viewportHeight > 0;
		this.domNode.style.display = visible ? '' : 'none';
		this.slider.hidden = !visible;
		if (!visible) return;

		const projection = this.source.readVisualProjection();
		const lineHeight = Math.max(1, this.source.readLayout().lineHeight);
		const rows = projection.visualLineCount + (padding.top + padding.bottom) / lineHeight;
		const pixelRatio = geometry.minimapCanvasInnerHeight / Math.max(1, geometry.minimapCanvasOuterHeight);
		// The horizontal scrollbar occupies the bottom of the vertical track even
		// when its auto thumb is faded out. Use that same extent for the document map.
		const horizontalScrollbarHeight = scrollbar.horizontal === ScrollbarVisibility.Visible || (scrollbar.horizontal === ScrollbarVisibility.Auto && context.scrollWidth > context.viewportWidth)
			? scrollbar.horizontalScrollbarSize : 0;
		const trackHeight = Math.max(0, context.viewportHeight - horizontalScrollbarHeight);
		this.contentHeight = Math.min(trackHeight, Math.max(0, rows * geometry.minimapLineHeight / Math.max(1, pixelRatio)));
		const scaleY = geometry.minimapIsSampling ? this.contentHeight * pixelRatio / rows : geometry.minimapLineHeight;
		const viewportRows = context.viewportHeight / lineHeight;
		this.sliderHeight = Math.min(this.contentHeight, Math.max(8, viewportRows * scaleY / pixelRatio));
		const scrollRange = Math.max(0, context.scrollHeight - context.viewportHeight);
		const scrollRatio = scrollRange > 0 ? context.scrollTop / scrollRange : 0;
		this.sliderTop = scrollRatio * (this.contentHeight - this.sliderHeight);
		const rasterHeight = this.contentHeight * pixelRatio;
		const rasterOffset = scrollRatio * Math.max(0, rows * scaleY - rasterHeight);
		this.domNode.classList.toggle('stanza-editor-minimap-hover-slider', minimap.showSlider === 'mouseover');
		this.domNode.classList.toggle('has-right-overflow', context.scrollWidth > context.scrollLeft + context.viewportWidth);
		this.domNode.style.left = `${geometry.minimapLeft}px`;
		this.domNode.style.top = '0px';
		this.domNode.style.width = `${geometry.minimapWidth}px`;
		this.domNode.style.height = `${trackHeight}px`;
		this.slider.style.top = `${this.sliderTop}px`;
		this.slider.style.height = `${this.sliderHeight}px`;
		this.canvas.style.width = `${geometry.minimapCanvasOuterWidth}px`;
		this.canvas.style.height = `${geometry.minimapCanvasOuterHeight}px`;
		const width = Math.max(1, Math.round(geometry.minimapCanvasInnerWidth));
		const height = Math.max(1, Math.round(geometry.minimapCanvasInnerHeight));
		// Placement-only changes reuse the raster. Proportional scrolling changes
		// its document window; sampling keeps the whole-document raster stable.
		const rasterKey = [
			width,
			height,
			geometry.minimapScale,
			geometry.minimapLineHeight,
			scaleY,
			rasterOffset,
			this.contentHeight,
			context.viewportHeight,
			padding.top,
			padding.bottom,
			rows,
			this.source.model.getOptions().tabSize,
		].join(':');
		const version = this.source.model.version;
		const revision = this.source.readProjectionRevision();
		// Keep slider and geometry changes synchronous. Coalesce edits without
		// restarting the timer so continuous typing cannot starve the overview.
		if (this.rasterKey === rasterKey && this.rasterVersion !== version && !this.repaintDue) {
			if (!this.repaint.isScheduled()) this.repaint.schedule();
			return;
		}
		if (this.rasterDirty || this.dirtyTo || this.rasterKey !== rasterKey || this.projectionRevision !== revision || this.rasterVersion !== version) {
			this.repaint.cancel();
			this.repaintDue = false;
			if (this.canvas.width !== width) this.canvas.width = width;
			if (this.canvas.height !== height) this.canvas.height = height;
			this.paint(geometry, scaleY, rasterOffset, !this.rasterDirty && this.rasterKey === rasterKey && this.dirtyTo > 0);
			this.dirtyFrom = Infinity;
			this.dirtyTo = 0;
			this.rasterKey = rasterKey;
			this.rasterVersion = version;
			this.projectionRevision = revision;
			this.rasterDirty = false;
		}
	}

	private invalidateRows(first: number, last: number): boolean {
		this.dirtyFrom = Math.min(this.dirtyFrom, first);
		this.dirtyTo = Math.max(this.dirtyTo, last);
		return true;
	}

	private invalidateRaster(): boolean {
		this.rasterDirty = true;
		this.setShouldRender();
		return true;
	}

	private paint(geometry: EditorMinimapLayoutInfo, scaleY: number, rasterOffset: number, rowsOnly: boolean): void {
		const painter = this.canvas.getContext('2d');
		if (!painter) return;
		const padding = this._context.configuration.options.get(EditorOption.padding);
		const tabSize = this.source.model.getOptions().tabSize;
		const width = this.canvas.width;
		const height = this.canvas.height;
		const projection = this.source.readVisualProjection();
		const lineHeight = Math.max(1, this.source.readLayout().lineHeight);
		const paddingRows = padding.top / lineHeight;
		const fontInfo = this._context.configuration.options.get(EditorOption.fontInfo);
		const renderer = MinimapCharRendererFactory.create(geometry.minimapScale, fontInfo.fontFamily);
		const charWidth = Constants.BASE_CHAR_WIDTH * renderer.scale;
		const force1pxHeight = scaleY < Constants.BASE_CHAR_HEIGHT * renderer.scale;
		const glyphHeight = force1pxHeight ? 1 : Constants.BASE_CHAR_HEIGHT * renderer.scale;
		const innerLinePadding = Math.max(0, Math.floor((scaleY - glyphHeight) / 2));
		const colors = MinimapTokensColorTracker.getInstance();
		const hasTokenColors = (TokenizationRegistry.getColorMap()?.length ?? 0) > 2;
		const backgroundColor = this._context.theme.getColor(editorBackground)!.rgba;
		const foregroundColor = this._context.theme.getColor(editorForeground)!.rgba;
		const background = new RGBA8(backgroundColor.r, backgroundColor.g, backgroundColor.b, Math.round(backgroundColor.a * 255));
		const foreground = new RGBA8(foregroundColor.r, foregroundColor.g, foregroundColor.b, Math.round(foregroundColor.a * 255));
		const fullRange = new Range(1, 1, this._context.viewModel.getLineCount(), this._context.viewModel.getLineMaxColumn(this._context.viewModel.getLineCount()));
		const decorations = this._context.viewModel.getMinimapDecorationsInRange(fullRange);
		// Sampling can share pixels between lines. Markers and section headers
		// can cross row boundaries. Both the old and new raster must be plain.
		const plain = projection.isIdentity && scaleY >= glyphHeight && !decorations.length;
		const patch = rowsOnly && this.canPatchRows && plain;
		this.canPatchRows = plain;
		// A raster row can represent many source rows. Sample before reading text
		// and tokens, so large files neither overpaint rows nor block text rendering.
		const startLine = Math.max(0, Math.floor(rasterOffset / scaleY - paddingRows));
		const endLine = Math.min(projection.visualLineCount, Math.ceil((rasterOffset + height) / scaleY - paddingRows));
		const firstLine = patch ? Math.max(startLine, this.dirtyFrom - 1) : startLine;
		const lastLine = patch ? Math.min(endLine, this.dirtyTo) : endLine;
		if (patch && firstLine >= lastLine) return;
		const top = patch ? Math.max(0, Math.floor((firstLine + paddingRows) * scaleY - rasterOffset)) : 0;
		const bottom = patch ? Math.min(height, Math.floor((lastLine + paddingRows) * scaleY - rasterOffset)) : height;
		if (bottom <= top) return;
		const image = painter.createImageData(width, bottom - top);
		const lineCount = lastLine - firstLine;
		const sampleCount = Math.min(lineCount, Math.ceil(lineCount * scaleY));
		for (let sample = 0; sample < sampleCount; sample++) {
			const line = projection.lineAt(firstLine + Math.floor(sample * lineCount / sampleCount))!;
			const y = Math.floor((line.visualLineIndex + paddingRows) * scaleY - rasterOffset) + innerLinePadding - top;
			if (y < 0 || y + glyphHeight > image.height) {
				continue;
			}
			const tokens = this.source.model.tokenization.getLineTokens(line.logicalLineIndex + 1);
			const text = tokens.getLineContent().slice(line.startColumn, line.endColumn);
			const renderedTokens = this.source.semanticTokenSource?.getLineTokens(line.logicalLineIndex) ?? [];
			const tokenColors = renderedTokens.map(token => {
				const presentation = resolveSemanticTokenPresentation(token, this._context.theme.value, this.source.semanticHighlightingEnabled(this._context.theme.value));
				const color = presentation.foreground === undefined ? undefined : Color.fromHex(presentation.foreground).rgba;
				return color ? new RGBA8(color.r, color.g, color.b, Math.round(color.a * 255)) : undefined;
			});
			let renderedTokenIndex = 0;
			let column = Math.round((line.wrappedTextIndentWidth ?? 0) / fontInfo.typicalHalfwidthCharacterWidth);
			for (let offset = 0; offset < text.length && (column + 1) * charWidth <= width; offset++) {
				const charCode = text.charCodeAt(offset);
				if (charCode === 9) {
					column += tabSize - column % tabSize;
					continue;
				}
				if (charCode === 32) {
					column++;
					continue;
				}
				const tokenIndex = tokens.findTokenIndexAtOffset(line.startColumn + offset);
				const sourceOffset = line.startColumn + offset;
				while (renderedTokenIndex < renderedTokens.length && renderedTokens[renderedTokenIndex].endColumn <= sourceOffset) {
					renderedTokenIndex++;
				}
				const renderedToken = renderedTokens[renderedTokenIndex];
				const renderedColor = renderedToken && renderedToken.startColumn <= sourceOffset ? tokenColors[renderedTokenIndex] : undefined;
				const color = renderedColor ?? (hasTokenColors ? colors.getColor(tokens.getForeground(tokenIndex)) : foreground);
				const characterColumns = isFullWidthCharacter(charCode) ? 2 : 1;
				// Wide characters still occupy two cells when the compact font uses
				// a replacement glyph rather than a dedicated character bitmap.
				for (let cell = 0; cell < characterColumns && (column + 1) * charWidth <= width; cell++, column++) {
					const x = column * charWidth;
					const alpha = color.a;
					if (geometry.renderMinimap === RenderMinimap.Text) {
						renderer.renderChar(image, x, y, charCode, color, alpha, background, 0, renderer.scale, colors.backgroundIsLight(), force1pxHeight);
					} else {
						renderer.blockRenderChar(image, x, y, color, alpha, background, 0, force1pxHeight);
					}
				}
			}
		}
		painter.putImageData(image, 0, top);
		// Ranges are already in visual coordinates, including wrapping and folding.
		// Paint gutter markers last so an inline diagnostic cannot cover a Git marker.
		for (const position of [MinimapPosition.Inline, MinimapPosition.Gutter]) {
			for (const decoration of decorations) {
				const minimap = decoration.options.minimap;
				if (!minimap || minimap.sectionHeaderStyle || minimap.position !== position || !minimap.color) continue;
				const color = typeof minimap.color === 'string' ? minimap.color : this._context.theme.getColor(minimap.color.id)?.toString();
				if (!color) continue;
				painter.fillStyle = color;
				const first = Math.max(decoration.range.startLineNumber, startLine + 1);
				const last = Math.min(decoration.range.endLineNumber, endLine);
				for (let line = first; line <= last; line++) {
					const top = Math.floor((line - 1 + paddingRows) * scaleY - rasterOffset);
					const markerHeight = Math.max(2, Math.ceil(scaleY));
					if (position === MinimapPosition.Gutter) {
						painter.fillRect(2, top, 3, markerHeight);
						continue;
					}
					const text = this._context.viewModel.getLineContent(line);
					const startColumn = line === decoration.range.startLineNumber ? decoration.range.startColumn : 1;
					const endColumn = line === decoration.range.endLineNumber ? decoration.range.endColumn : text.length + 1;
					if (endColumn === 1 && line !== decoration.range.startLineNumber) continue;
					const left = CursorColumns.visibleColumnFromColumn(text, startColumn, tabSize) * charWidth;
					const right = CursorColumns.visibleColumnFromColumn(text, endColumn, tabSize) * charWidth;
					painter.fillRect(left, top, Math.max(2, right - left), markerHeight);
				}
			}
		}
		const pixelRatio = geometry.minimapCanvasInnerHeight / Math.max(1, geometry.minimapCanvasOuterHeight);
		let headerStyle: { fontSize: number; letterSpacing: number; background: string; foreground: string; } | undefined;
		for (const decoration of decorations) {
			const header = decoration.options.minimap;
			if (!header?.sectionHeaderStyle || !header.sectionHeaderText) continue;
			const top = Math.floor((decoration.range.startLineNumber - 1 + paddingRows) * scaleY - rasterOffset);
			if (top < 0 || top >= height) continue;
			if (!headerStyle) {
				const minimap = this._context.configuration.options.get(EditorOption.minimap);
				headerStyle = {
					fontSize: minimap.sectionHeaderFontSize * pixelRatio,
					letterSpacing: minimap.sectionHeaderLetterSpacing * pixelRatio,
					background: this._context.theme.getColor(editorBackground)!.toString(),
					foreground: this._context.theme.getColor(editorForeground)!.toString(),
				};
				painter.font = `600 ${headerStyle.fontSize}px ${fontInfo.fontFamily}`;
				painter.textBaseline = 'top';
			}
			painter.fillStyle = headerStyle.background;
			painter.fillRect(0, top, width, Math.ceil(headerStyle.fontSize * 1.3));
			painter.fillStyle = headerStyle.foreground;
			let left = 2 * pixelRatio;
			for (const character of header.sectionHeaderText) {
				painter.fillText(character, left, top);
				left += painter.measureText(character).width + headerStyle.letterSpacing;
				if (left >= width) break;
			}
			if (header.sectionHeaderStyle === MinimapSectionHeaderStyle.Underlined) {
				painter.fillRect(0, top + Math.ceil(headerStyle.fontSize * 1.2), width, Math.max(1, pixelRatio));
			}
		}
	}

	private moveTo(clientY: number): void {
		const bounds = this.domNode.getBoundingClientRect();
		if (bounds.height <= 0) return;
		const layout = this.source.readLayout();
		const travel = this.contentHeight - this.sliderHeight;
		const ratio = travel > 0 ? clamp((clientY - bounds.top - this.dragOffset) / travel, 0, 1) : 0;
		this.source.scrollTo({ left: layout.scrollPosition.left, top: ratio * layout.maximumScrollPosition.top });
	}
}

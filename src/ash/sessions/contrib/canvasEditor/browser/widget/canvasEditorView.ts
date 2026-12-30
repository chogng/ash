import { canvasSvgRotation } from '../rendering/canvasPaintRendering.js';
import { svg as createSvg, addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { foreground } from '../../../../../platform/theme/common/colors/baseColors.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import type { CanvasViewport, CanvasFrame, CanvasPoint, CanvasBounds } from '../../common/canvasGeometry.js';
import { getCanvasPaint } from '../../common/model/canvasPaint.js';
import { canvasEffects } from '../../common/model/canvasEffects.js';
import { canvasWidthLocation } from '../../common/model/canvasVectorStroke.js';
import { canvasPathEditingContours } from '../../common/model/canvasVector.js';
import './canvasEditorView.css';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { CanvasConfiguration } from '../../common/canvasEditorConfiguration.js';
import { CanvasTool } from '../../common/canvasKinds.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import type { CanvasImageSource } from '../rendering/canvasMedia.js';
import { renderCanvasShape } from '../rendering/canvasSvgRenderer.js';

interface CanvasRenderState {
	readonly incremental?: boolean;
	readonly shapes: readonly CanvasShape[];
	readonly images: ReadonlyMap<string, CanvasImageSource>;
	readonly selectedShapes: readonly CanvasShape[];
	readonly draft: CanvasShape | undefined;
	readonly showPathHandles: boolean;
	readonly showWidthHandles?: boolean;
	readonly gradient?: { paintId?: string; stopId?: string; };
	readonly blur?: { effectId?: string; handle: 'start' | 'end'; };
	readonly selectedWidthPoints?: ReadonlySet<string>;
	readonly selectionRect?: CanvasBounds;
	readonly activeContour?: number;
	readonly selectedNodes?: ReadonlySet<number>;
	readonly scale: number;
	readonly opacity: ReadonlyMap<string, number> | undefined;
}

/** The editor owns the viewport, shapes and selection overlays for one pane. */
export class CanvasEditorView extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly worldDomNode: HTMLElement;
	private readonly boundsDomNode: SVGSVGElement;
	private readonly selectionBoundsDomNodes: SVGRectElement[] = [];
	private cursorVersion = 0;
	private readonly shapesDomNode: SVGSVGElement;
	private readonly selectionDomNode: SVGGElement;
	public readonly overlayDomNode: SVGGElement;
	private readonly renderedShapes = new Map<string, SVGGraphicsElement>();
	private retained?: WeakMap<Element, CanvasShape>;
	private drawingDomNode: SVGGraphicsElement | undefined;

	constructor(
		ownerDocument: Document,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.domNode = h(ownerDocument, 'div', { className: 'ash-canvas-viewport' });
		this.worldDomNode = h(ownerDocument, 'div', { className: 'ash-canvas-world' });
		this.boundsDomNode = createSvg(ownerDocument, 'svg', { className: 'ash-canvas-selection', attributes: { 'aria-hidden': 'true' } });
		this.selectionDomNode = createSvg(ownerDocument, 'g', { className: 'ash-sessions-design-selection', attributes: { 'aria-hidden': 'true' } });
		this.overlayDomNode = createSvg(ownerDocument, 'g');
		this.shapesDomNode = createSvg(ownerDocument, 'svg', { className: 'ash-sessions-design-shapes' }, this.selectionDomNode, this.overlayDomNode);
		this.worldDomNode.append(this.shapesDomNode, this.boundsDomNode);
		this.domNode.append(this.worldDomNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(addDisposableListener(this.domNode, 'pointerdown', () => this.setFocused(false)));
		this._register(toDisposable(() => this.cursorVersion++));
		this._register(themeService.onDidColorThemeChange(() => { void this.updatePointerCursor(); }));
		this._register(themeService.onDidProductIconThemeChange(() => { void this.updatePointerCursor(); }));
		void this.updatePointerCursor();
		this.updateCursorConfiguration();
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(CanvasConfiguration.usePointerCursor)) { this.updateCursorConfiguration(); }
		}));
	}

	public setFocused(isFocused: boolean): void { this.domNode.classList.toggle('focused', isFocused); }

	public setTool(tool: CanvasTool): void {
		this.domNode.classList.toggle('hand-tool', tool === CanvasTool.Hand);
		this.domNode.classList.toggle('drawing-tool', tool !== CanvasTool.Hand && tool !== CanvasTool.Select);
	}

	public applyTransform(viewport: CanvasViewport): void {
		this.worldDomNode.style.transform = `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.scale})`;
		this.domNode.style.setProperty('--ash-canvas-pan-x', `${viewport.panX}px`);
		this.domNode.style.setProperty('--ash-canvas-pan-y', `${viewport.panY}px`);
		this.domNode.style.setProperty('--ash-canvas-scale', `${viewport.scale}`);
	}

	public render(state: CanvasRenderState): void {
		const ids = new Set(state.shapes.map(shape => shape.id));
		for (const [id, element] of this.renderedShapes) {
			if (!ids.has(id)) { element.remove(); this.renderedShapes.delete(id); }
		}
		const backdrop: SVGGraphicsElement[] = [];
		this.retained = state.incremental && !state.opacity ? this.retained ?? new WeakMap() : undefined;
		let cursor = this.shapesDomNode.firstElementChild;
		for (const shape of state.shapes) {
			const previous = this.renderedShapes.get(shape.id);
			// Apply animation opacity before rendering so isolated paint groups and filter sources agree.
			const appearance = (shape: CanvasShape): CanvasShape => ({ ...shape, opacity: state.opacity?.get(shape.id) ?? shape.opacity, ...(shape.kind === 'frame' || shape.kind === 'group' ? { children: shape.children.map(appearance) } : {}) });
			const element = renderCanvasShape(state.opacity ? appearance(shape) : shape, previous, state.images, backdrop, this.retained);
			backdrop.push(element);
			if (previous !== element) {
				element.setAttribute('aria-hidden', 'true');
				if (previous === cursor) cursor = previous.nextElementSibling;
				previous?.remove();
				this.renderedShapes.set(shape.id, element);
			}
			if (element !== cursor) this.shapesDomNode.insertBefore(element, cursor);
			cursor = element.nextElementSibling;
		}
		const draft = state.draft;
		if (draft) {
			const preview = renderCanvasShape(draft, this.drawingDomNode);
			preview.setAttribute('aria-hidden', 'true');
			if (preview !== this.drawingDomNode) { this.drawingDomNode?.remove(); this.drawingDomNode = preview; }
			preview.removeAttribute('data-shape-id');
			preview.classList.add('ash-design-drawing-preview');
			this.shapesDomNode.insertBefore(preview, this.selectionDomNode);
		} else {
			this.drawingDomNode?.remove();
			this.drawingDomNode = undefined;
		}
		const selected = state.selectedShapes;
		this.renderSelection(selected);
		this.selectionDomNode.replaceChildren();
		if (selected.length === 1) this.renderHandles(selected[0], state);
		if (state.selectionRect) this.selectionDomNode.append(createSvg(this.domNode.ownerDocument, 'rect', { attributes: { ...state.selectionRect } }));
		this.selectionDomNode.classList.toggle('visible', selected.length > 0);
	}

	private renderHandles(shape: CanvasShape, state: CanvasRenderState): void {
		if (!state.showPathHandles && !state.showWidthHandles && !state.blur && !state.gradient) return;
		const doc = this.domNode.ownerDocument;
		const group = createSvg(doc, 'g', { attributes: { transform: canvasSvgRotation(shape) } });
		const point = ({ x, y }: CanvasPoint) => ({ x: shape.x + x * shape.width, y: shape.y + y * shape.height });
		const line = (a: CanvasPoint, b: CanvasPoint, dataset?: Record<string, string>) =>
			createSvg(doc, 'line', { attributes: { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, dataset });
		const handle = (p: CanvasPoint, radius: number, dataset: Record<string, string>, selected = false, fill?: string) =>
			createSvg(doc, 'circle', {
				className: ['ash-sessions-design-path-handle', selected && 'selected'], dataset,
				attributes: { cx: p.x, cy: p.y, r: radius / state.scale }, style: fill ? { fill } : undefined,
			});
		if (state.showPathHandles && shape.kind === 'path') {
			const control = (anchor: CanvasPoint, offset: CanvasPoint, data: Record<string, string>) => {
				if (anchor.x === offset.x && anchor.y === offset.y) return [];
				const position = point(offset);
				return [line(point(anchor), position), handle(position, 4, data)];
			};
			for (const [contourIndex, contour] of canvasPathEditingContours(shape).entries()) {
				for (const [index, node] of contour.nodes.entries()) {
					const data = { pathNode: String(index), pathContour: String(contourIndex) };
					for (const side of ['incoming', 'outgoing'] as const) {
						group.append(...control(node, node[side], { ...data, pathPoint: side }));
					}
					group.append(handle(point(node), 5, { ...data, pathPoint: 'anchor' }, state.activeContour === contourIndex && state.selectedNodes?.has(index)));
				}
			}
			if (shape.network) {
				for (const [edgeIndex, edge] of shape.network.edges.entries()) {
					for (const [side, index] of [['outgoing', edge.start], ['incoming', edge.end]] as const) {
						group.prepend(...control(shape.network.vertices[index], edge[side], {
							pathNode: String(index), pathContour: '0', pathPoint: side, networkEdge: String(edgeIndex),
						}));
					}
				}
			}
		}
		if (state.showWidthHandles && shape.kind === 'path') {
			for (const width of shape.widthPoints ?? []) {
				const location = canvasWidthLocation(shape, width.contour, width.position);
				if (!location) continue;
				const { normal } = location, radius = width.width * shape.strokeWidth / 2;
				const center = { x: shape.x + location.point.x, y: shape.y + location.point.y };
				const edge = (side: number) => ({ x: center.x + normal.x * radius * side, y: center.y + normal.y * radius * side });
				group.append(line(edge(-1), edge(1)));
				for (const side of [-1, 1, 0]) {
					group.append(handle(edge(side), side ? 4 : 5, { widthPoint: width.id, widthHandle: side ? 'edge' : 'center' }, state.selectedWidthPoints?.has(width.id)));
				}
			}
		}
		if (state.blur) {
			const effect = canvasEffects(shape).find(effect => effect.id === state.blur!.effectId);
			if (effect && effect.visible !== false && 'progressive' in effect && effect.progressive) {
				group.append(line(point(effect.progressive.start), point(effect.progressive.end), { blurHandle: 'axis' }));
				for (const side of ['start', 'end'] as const) {
					group.append(handle(point(effect.progressive[side]), 7, { blurHandle: side }, side === state.blur.handle));
				}
			}
		}
		if (state.gradient) {
			const paint = getCanvasPaint(shape, state.gradient.paintId);
			if (paint && paint.type !== 'solid') {
				const [a, b, c] = paint.handles.map(point);
				group.append(line(a, b, { gradientAxis: '' }), line(a, c));
				for (const [index, p] of [a, b, c].entries()) group.append(handle(p, 8, { gradientHandle: String(index) }));
				for (const stop of paint.stops) {
					const angle = stop.position * Math.PI * 2;
					const u = paint.type === 'angular' ? Math.cos(angle) : stop.position;
					const v = paint.type === 'angular' ? Math.sin(angle) : 0;
					const p = { x: a.x + (b.x - a.x) * u + (c.x - a.x) * v, y: a.y + (b.y - a.y) * u + (c.y - a.y) * v };
					group.append(handle(p, 5, { gradientStop: stop.id }, stop.id === state.gradient.stopId, stop.color));
				}
			}
		}
		if (group.childElementCount) this.selectionDomNode.append(group);
	}

	private updateCursorConfiguration(): void {
		this.domNode.classList.toggle('pointer-cursor', this.configurationService.getValue<boolean>(CanvasConfiguration.usePointerCursor));
	}

	private renderSelection(bounds: readonly CanvasFrame[]): void {
		for (const rect of this.selectionBoundsDomNodes.splice(bounds.length)) { rect.remove(); }
		for (const [index, bound] of bounds.entries()) {
			let rect = this.selectionBoundsDomNodes[index];
			if (!rect) {
				rect = createSvg(this.domNode.ownerDocument, 'rect');
				this.selectionBoundsDomNodes.push(rect);
				this.boundsDomNode.append(rect);
			}
			for (const key of ['x', 'y', 'width', 'height'] as const) { rect.setAttribute(key, `${bound[key]}`); }
			rect.setAttribute('transform', canvasSvgRotation(bound));
		}
		this.boundsDomNode.classList.toggle('visible', bounds.length > 0);
	}

	private async updatePointerCursor(): Promise<void> {
		const version = ++this.cursorVersion;
		const document = this.domNode.ownerDocument;
		if (!document.fonts) return;
		// Read the owning window's font profile after the constructor's host mounts.
		await Promise.resolve();
		if (version !== this.cursorVersion) return;
		const color = this.themeService.getColorTheme().getColorCss(foreground)!;
		const probe = appendIcon(Lxicon.cursor2, this.domNode);
		const style = document.defaultView!.getComputedStyle(probe);
		const font = `${style.fontStyle || 'normal'} ${style.fontWeight || '400'} 24px ${style.fontFamily || '"Ash UI Icons"'}`;
		const character = probe.dataset.ashIconCharacter!;
		probe.remove();
		// Native cursors require an image URL. Rasterize the prepared glyph rather
		// than importing, recoloring or converting its source SVG in the renderer.
		try {
			if (!(await document.fonts.load(font, character)).length || version !== this.cursorVersion) return;
		} catch { return; }
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 24;
		const context = canvas.getContext('2d');
		if (!context) return;
		context.font = font;
		context.fillStyle = color;
		context.fillText(character, 0, 24);
		// The hotspot follows the artwork's tip at (4.5, 3.258) in its 16-unit viewBox.
		this.domNode.style.setProperty('--ash-canvas-pointer-cursor', `url("${canvas.toDataURL()}") 6 4, default`);
	}
}

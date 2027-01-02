import type { CanvasBounds } from '../../../common/canvasGeometry.js';
import type { WasmCanvasScene } from '../../../common/engine/wasmCanvasScene.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import type { CanvasLiveView } from './canvasLiveView.js';
import type { CanvasImageSource } from '../canvasMedia.js';
import { CanvasSvgLayers } from '../svg/canvasSvgLayers.js';
import type { PaintArea } from './canvasVisibleScene.js';
import { renderCanvasShape } from '../svg/canvasSvgRenderer.js';

/** Retained editing surface. Drafts and selection overlays follow its children. */
export class CanvasBoard {
	private rendered = new Map<string, SVGGraphicsElement>();
	private retained?: WeakMap<Element, CanvasShape>;
	private layers?: CanvasSvgLayers;
	private area?: PaintArea;
	private roots?: readonly CanvasShape[];
	private editingId?: string;
	private background?: string;
	private showGrid = false;
	private rasterized = false;

	get paintsBackground(): boolean { return !!this.live?.paintsBackground; }

	domPreview = false;

	constructor(private readonly svg: SVGSVGElement, private readonly scene: WasmCanvasScene, private readonly live?: CanvasLiveView) {
		// A standalone board has no text baseline. Keep its first layout
		// independent of the host document's inline font metrics.
		if (!svg.hasAttribute('display')) svg.setAttribute('display', 'block');
	}

	render(shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, viewport: CanvasBounds, zoom: number, opacity?: ReadonlyMap<string, number>, editingId?: string, background?: string, showGrid = false): void {
		const owner = this.svg.ownerDocument.defaultView;
		const optimized = !this.domPreview && !opacity && (this.live || !this.scene.requiresFullSvg && owner?.Path2D) && viewport.width && viewport.height;
		const pixels = zoom * (owner?.devicePixelRatio ?? 1);
		const previous = this.area;
		if (optimized) {
			// A complete board can travel with the CSS camera. Otherwise keep
			// a small border so pointer-sized pans stay within the backing store.
			const contained = previous && viewport.x >= previous.x && viewport.y >= previous.y
				&& viewport.x + viewport.width <= previous.x + previous.width && viewport.y + viewport.height <= previous.y + previous.height;
			if (!previous || previous.pixels !== pixels
				|| viewport.width * 2 < previous.width || viewport.height * 2 < previous.height
				|| !contained && (this.paintsBackground || this.scene.requiresFullSvg || !this.scene.coveredBy(previous))) {
				const margin = 48 / zoom;
				this.area = { x: viewport.x - margin, y: viewport.y - margin, width: viewport.width + margin * 2, height: viewport.height + margin * 2, pixels };
			}
			this.layers ??= new CanvasSvgLayers(this.svg.ownerDocument, this.scene);
		} else {
			this.area = undefined;
			this.layers = undefined;
		}
		if (this.area && previous === this.area && shapes === this.roots
			&& (this.live ? editingId === this.editingId && background === this.background && showGrid === this.showGrid && this.live.matchesImages(images) : !this.scene.hasExternalContent)) return;
		this.editingId = editingId;
		this.background = background;
		this.showGrid = showGrid;
		this.roots = shapes;
		if (!!previous !== !!this.area || opacity) this.retained = undefined;
		if (!opacity) this.retained ??= new WeakMap();
		let layers = this.layers;
		layers?.begin(this.area);
		if (this.live) {
			const painted = !!(this.area && layers && this.live.paint(this.area, shapes, images, layers, editingId, background, showGrid));
			// A lost context can hide the canvas before this render. Track
			// the SVG representation independently from DOM visibility.
			if (painted !== this.rasterized) {
				this.rasterized = painted;
				this.live.canvas.hidden = !painted;
				// The fallback may wrap a target in filters or paint groups.
				for (const element of this.rendered.values()) element.remove();
				this.rendered.clear();
			}
			if (!painted && (this.scene.requiresFullSvg || !owner?.Path2D)) layers = undefined;
		}
		if (layers && this.area) layers.prepare(this.area, this.rasterized);
		// Apply animation opacity before rendering so isolated paint groups and filter sources agree.
		const appearance = (shape: CanvasShape): CanvasShape => ({ ...shape, opacity: opacity?.get(shape.id) ?? shape.opacity, ...(shape.kind === 'frame' || shape.kind === 'group' ? { children: shape.children.map(appearance) } : {}) });
		const backdrop: SVGGraphicsElement[] = [];
		const next = new Map<string, SVGGraphicsElement>();
		const count = layers?.count() ?? shapes.length;
		for (let i = 0; i < count; i++) {
			const batch = layers?.batch(i);
			if (batch) {
				backdrop.push(batch.element);
				next.set(batch.id, batch.element);
				i += batch.count - 1;
				continue;
			}
			const shape = layers?.shape(i) ?? shapes[i];
			if (layers?.omit(shape, count)) continue;
			const element = renderCanvasShape(opacity ? appearance(shape) : shape, this.rendered.get(shape.id), images, backdrop, this.retained, layers);
			backdrop.push(element);
			next.set(shape.id, element);
		}
		layers?.end();
		for (const [id, element] of this.rendered) {
			if (next.get(id) !== element) element.remove();
		}
		let cursor = this.svg.firstElementChild;
		for (const [id, element] of next) {
			if (this.rendered.get(id) !== element) element.setAttribute('aria-hidden', 'true');
			if (element !== cursor) this.svg.insertBefore(element, cursor);
			cursor = element.nextElementSibling;
		}
		this.rendered = next;
	}
}

import type { CanvasBounds } from '../../common/canvasGeometry.js';
import type { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import type { CanvasImageSource } from './canvasMedia.js';
import { CanvasPathLayers, type PaintArea } from './canvasPathLayers.js';
import { renderCanvasShape } from './canvasSvgRenderer.js';

/** Retained editor surface. Drafts and selection overlays follow its children.
 * Export and presentation continue to render complete, standalone SVG trees. */
export class CanvasBoard {
	private rendered = new Map<string, SVGGraphicsElement>();
	private retained?: WeakMap<Element, CanvasShape>;
	private layers?: CanvasPathLayers;
	private area?: PaintArea;
	private roots?: readonly CanvasShape[];

	constructor(private readonly svg: SVGSVGElement, private readonly scene: WasmCanvasScene) {
		// A standalone board has no text baseline. Keep its first layout
		// independent of the host document's inline font metrics.
		if (!svg.hasAttribute('display')) svg.setAttribute('display', 'block');
	}

	render(shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, viewport: CanvasBounds, zoom: number, opacity?: ReadonlyMap<string, number>): void {
		const owner = this.svg.ownerDocument.defaultView;
		const optimized = !opacity && !this.scene.requiresFullSvg && owner?.Path2D && viewport.width && viewport.height;
		const pixels = zoom * (owner?.devicePixelRatio ?? 1);
		const previous = this.area;
		if (optimized) {
			// A complete board can travel with the CSS camera. Otherwise keep
			// a small border so pointer-sized pans stay within the backing store.
			const contained = previous && viewport.x >= previous.x && viewport.y >= previous.y
				&& viewport.x + viewport.width <= previous.x + previous.width && viewport.y + viewport.height <= previous.y + previous.height;
			if (!previous || previous.pixels !== pixels
				|| viewport.width * 2 < previous.width || viewport.height * 2 < previous.height
				|| !contained && !this.scene.coveredBy(previous)) {
				const margin = 48 / zoom;
				this.area = { x: viewport.x - margin, y: viewport.y - margin, width: viewport.width + margin * 2, height: viewport.height + margin * 2, pixels };
			}
			this.layers ??= new CanvasPathLayers(this.svg.ownerDocument, this.scene);
		} else {
			this.area = undefined;
			this.layers = undefined;
		}
		if (this.area && previous === this.area && shapes === this.roots && !this.scene.hasExternalContent) return;
		this.roots = shapes;
		if (!!previous !== !!this.area || opacity) this.retained = undefined;
		if (!opacity) this.retained ??= new WeakMap();
		const layers = this.layers;
		layers?.begin(this.area);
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

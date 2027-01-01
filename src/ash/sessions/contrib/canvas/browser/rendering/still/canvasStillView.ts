import { getWindow, svg } from '../../../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import type { CanvasBounds } from '../../../common/canvasGeometry.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import { canvasTreeSome } from '../../../common/model/canvasShapes.js';
import type { CanvasImageSource } from '../canvasMedia.js';
import { renderCanvasStill } from './canvasRaster.js';
import { renderCanvasScene } from '../svg/canvasSvgRenderer.js';

export const hasCanvasLinks = canvasTreeSome(shape => !!shape.interactions?.length
	|| shape.kind === 'text' && (!!shape.textLink || !!shape.textRuns?.some(run => run.style.textLink)));

/** The SVG viewport owns layout and camera transforms. Only the latest
 * request can publish pixels into a recycled thumbnail or a presentation. */
export class CanvasStillView extends Disposable {
	private request?: AbortController;

	constructor(private readonly viewport: SVGSVGElement) { super(); }

	clear(): void {
		this.request?.abort();
		this.request = undefined;
		this.viewport.replaceChildren();
	}

	showFrame(frame: CanvasShape, images: ReadonlyMap<string, CanvasImageSource>, maxEdge?: number): void {
		const { width, height } = frame;
		const owner = getWindow(this.viewport);
		const pixels = maxEdge ?? Math.min(3840, Math.max(owner.screen.width, owner.screen.height, owner.innerWidth, owner.innerHeight) * owner.devicePixelRatio);
		const previous = this.viewport.firstElementChild;
		if (previous && (!this.request || previous.getAttribute('data-shape-id') !== frame.id)) this.clear();
		this.viewport.setAttribute('viewBox', `0 0 ${width} ${height}`);
		this.show([{ ...frame, x: 0, y: 0, rotation: 0 }], images, { x: 0, y: 0, width, height }, pixels / Math.max(width, height));
	}

	show(shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, bounds: CanvasBounds, scale: number): void {
		this.request?.abort();
		const viewport = this.viewport;
		const fallback = () => {
			viewport.replaceChildren();
			renderCanvasScene(viewport, shapes, images);
		};
		if (!getWindow(viewport).CanvasRenderingContext2D) return fallback();
		this.request = new AbortController();
		const { signal } = this.request;
		const { x, y, width, height } = bounds;
		const owner = viewport.ownerDocument;
		void renderCanvasStill(owner, shapes, images, bounds, scale, signal).then(canvas => {
			if (signal.aborted) return;
			const layer = svg(owner, 'foreignObject', {
				attributes: {
					x: String(x), y: String(y), width: String(width), height: String(height), overflow: 'hidden',
				}
			});
			if (shapes.length === 1) layer.dataset.shapeId = shapes[0].id;
			Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' });
			layer.append(canvas);
			viewport.replaceChildren(layer);
		}).catch(error => {
			if (signal.aborted) return;
			fallback();
			onUnexpectedError(error);
		});
	}

	protected override disposeCore(): void {
		this.clear();
		super.disposeCore();
	}
}

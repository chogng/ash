import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { disposableTimeout, TaskQueue } from '../../../../../../base/common/async.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import type { CanvasImageSource } from '../canvasMedia.js';
import type { CanvasVisibleShapes, PaintArea } from './canvasVisibleScene.js';
import { CanvasSurface, loadCanvasRenderer, type RenderEngine } from '../canvasRenderer.js';
import { projectCanvasEdits, type CanvasNode } from '../canvasScene.js';
import { ensureCanvasVectorGeometry } from '../canvasVectorGeometry.js';

interface LiveImage {
	readonly url: string;
	readonly request: AbortController;
	ready: boolean;
	retry?: IDisposable;
}

class LiveSurface extends CanvasSurface<InstanceType<RenderEngine['bindings']['CanvasEditorRenderer']>> {
	private nodes?: ReadonlyMap<string, CanvasNode>;
	private readonly mediaVersions = new Map<string, LiveImage>();
	private readonly uploads = new Set<string>();
	private readonly pending = new Set<string>();
	private readonly decoders = Array.from({ length: 4 }, () => new TaskQueue());
	private decoder = 0;
	private area?: PaintArea;
	private background?: string;
	private showGrid = false;
	get paintsBackground(): boolean {
		return !!this.background && this.background.length === 9 && !this.background.toLowerCase().endsWith('ff');
	}

	constructor(context: CanvasRenderingContext2D, engine: RenderEngine, private readonly invalidate: () => void) {
		super(context, engine.memory, new engine.bindings.CanvasEditorRenderer());
	}

	private async decode(version: string, images: ReadonlyMap<string, CanvasImageSource>, entry: LiveImage, attempt = 0): Promise<void> {
		const { signal } = entry.request;
		try {
			// Bound simultaneous full-resolution decodes on image-heavy boards.
			const queue = this.decoders[this.decoder++ % this.decoders.length];
			await queue.scheduleSkipIfCleared(() => this.loadImages(new Set([version]), images, signal));
		} catch {
			// A transient decode failure should recover without an unrelated
			// document edit. Leave broken media in SVG after two retries.
			if (!signal.aborted && attempt < 2) {
				entry.retry = disposableTimeout(() => {
					entry.retry?.dispose();
					entry.retry = undefined;
					if (images.get(version)?.url === entry.url) void this.decode(version, images, entry, attempt + 1);
				}, attempt ? 1000 : 150);
			}
			return;
		}
		if (signal.aborted || this.isDisposed) return;
		entry.ready = true;
		this.uploads.add(version);
		this.pending.delete(version);
		// Keep the SVG visible until every image in this projection is ready.
		if (!this.pending.size) this.invalidate();
	}

	matchesImages(images: ReadonlyMap<string, CanvasImageSource>): boolean {
		for (const [version, entry] of this.mediaVersions) {
			if (!entry.ready || entry.url !== images.get(version)?.url) return false;
		}
		return true;
	}

	private resolveImages(versions: ReadonlySet<string>, images: ReadonlyMap<string, CanvasImageSource>): boolean {
		for (const [version, entry] of this.mediaVersions) {
			if (versions.has(version) && entry.url === images.get(version)?.url) continue;
			entry.request.abort();
			entry.retry?.dispose();
			this.pending.delete(version);
			this.uploads.delete(version);
			this.renderer.removeImage(version);
			this.mediaVersions.delete(version);
		}
		let ready = true;
		for (const version of versions) {
			const entry = this.mediaVersions.get(version);
			if (entry) {
				if (!entry.ready) ready = false;
				continue;
			}
			ready = false;
			const image = images.get(version);
			if (!image) continue;
			const pending: LiveImage = { url: image.url, request: new AbortController(), ready: false };
			this.pending.add(version);
			this.mediaVersions.set(version, pending);
			void this.decode(version, images, pending);
		}
		return ready;
	}

	paint(area: PaintArea, shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, layers: CanvasVisibleShapes, editingId?: string, background?: string, showGrid = false): boolean {
		const scene = projectCanvasEdits(shapes, this.nodes, layers, editingId, this.uploads);
		if (!this.resolveImages(scene.versions, images)) return false;
		const backdrop = scene.needsBackground ? background : undefined;
		const grid = !!backdrop && showGrid;
		if (this.area === area && this.background === backdrop && this.showGrid === grid && !scene.changed && this.nodes) return true;
		const { canvas } = this.context;
		const { x, y } = area;
		const pixels = Math.min(area.pixels, 8192 / area.width, 8192 / area.height, Math.sqrt(16 * 1024 * 1024 / (area.width * area.height)));
		const width = Math.ceil(area.width * pixels), height = Math.ceil(area.height * pixels);
		if (this.area !== area) {
			if (canvas.width !== width) canvas.width = width;
			if (canvas.height !== height) canvas.height = height;
			canvas.style.left = `${x}px`;
			canvas.style.top = `${y}px`;
			canvas.style.width = `${width / pixels}px`;
			canvas.style.height = `${height / pixels}px`;
		}
		if (scene.placement && this.area === area && this.background === backdrop && this.showGrid === grid) {
			const { slots, shape } = scene.placement;
			this.present(this.renderer.place(new Uint32Array(slots), shape.x, shape.y, shape.rotation));
		} else {
			this.present(this.renderer.update(JSON.stringify({ view: { x, y, pixels, width, height, background: backdrop, grid }, edits: scene.edits })));
		}
		this.uploads.clear();
		this.background = backdrop;
		this.showGrid = grid;
		this.nodes = scene.nodes;
		this.area = area;
		return true;
	}

	override dispose(): void {
		for (const entry of this.mediaVersions.values()) {
			entry.request.abort();
			entry.retry?.dispose();
		}
		for (const queue of this.decoders) queue.clearPending();
		this.mediaVersions.clear();
		this.pending.clear();
		this.uploads.clear();
		this.context.canvas.width = 0;
		super.dispose();
	}
}

/** One surface per pane. Async work only requests a fresh projection, never
 * paints the shapes captured when a module or an image started loading. */
export class CanvasLiveView extends Disposable {
	readonly canvas: HTMLCanvasElement;
	private readonly surface = this._register(new MutableDisposable<LiveSurface>());
	private loading = false;
	private lost = false;
	private failed?: readonly CanvasShape[];

	get paintsBackground(): boolean { return !this.canvas.hidden && !!this.surface.value?.paintsBackground; }

	matchesImages(images: ReadonlyMap<string, CanvasImageSource>): boolean {
		return !this.canvas.hidden && !!this.surface.value?.matchesImages(images);
	}

	constructor(document: Document, private readonly invalidate: () => void) {
		super();
		this.canvas = document.createElement('canvas');
		this.canvas.className = 'ash-canvas-surface';
		this.canvas.setAttribute('aria-hidden', 'true');
		this.canvas.hidden = true;
		this._register(addDisposableListener(this.canvas, 'contextlost', () => {
			this.lost = true;
			this.surface.clear();
			this.canvas.hidden = true;
			this.invalidate();
		}));
		this._register(addDisposableListener(this.canvas, 'contextrestored', () => {
			this.lost = false;
			this.invalidate();
		}));
	}

	paint(area: PaintArea, shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, layers: CanvasVisibleShapes, editingId?: string, background?: string, showGrid = false): boolean {
		if (this.loading || this.failed === shapes || this.lost) return false;
		this.failed = undefined;
		const geometry = ensureCanvasVectorGeometry(shapes);
		if (!this.surface.value || geometry) {
			this.loading = true;
			void Promise.all([loadCanvasRenderer(), geometry]).then(([engine]) => {
				if (this.isDisposed) return;
				this.loading = false;
				const context = this.canvas.getContext('2d');
				if (!context) return;
				this.surface.value ??= new LiveSurface(context, engine, this.invalidate);
				this.invalidate();
			}, () => { this.loading = false; });
			return false;
		}
		try {
			return this.surface.value.paint(area, shapes, images, layers, editingId, background, showGrid);
		} catch (error) {
			// A partial patch cannot be reused. Rebuild from the next full projection.
			this.failed = shapes;
			this.surface.clear();
			console.warn('Canvas rendering failed. Using SVG.', error);
			return false;
		}
	}
}

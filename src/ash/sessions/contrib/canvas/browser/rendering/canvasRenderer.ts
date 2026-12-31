import { getWindow } from '../../../../../base/browser/dom.js';
import { subscribeCancellation } from '../../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasBounds } from '../../common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { resolveCanvasScene, resolveCanvasStill } from './canvasScene.js';
import type { CanvasImageSource as CanvasImage } from './canvasMedia.js';

async function initialize() {
	const bindings = await import('../../../../../../../.build/canvas-render/web/ash_canvas_render.js');
	const { memory } = await bindings.default();
	return { bindings, memory };
}

let loading: ReturnType<typeof initialize> | undefined;
let loaded: RenderEngine | undefined;

/** Synchronous document layout shares the live surface's WASM instance. */
export function currentCanvasRenderer(): RenderEngine | undefined { return loaded; }

export function loadCanvasRenderer() {
	return loading ??= initialize().then(engine => loaded = engine).catch(error => { loading = undefined; throw error; });
}

export type RenderEngine = Awaited<ReturnType<typeof initialize>>;

type NativeRenderer = InstanceType<RenderEngine['bindings']['CanvasRenderer']>;
type EditorRenderer = InstanceType<RenderEngine['bindings']['CanvasEditorRenderer']>;

/** Decode inputs and present changed pixels for all WASM canvas surfaces. */
export class CanvasSurface<T extends NativeRenderer | EditorRenderer> extends Disposable {
	private media?: CanvasRenderingContext2D;

	constructor(
		protected readonly context: CanvasRenderingContext2D,
		private readonly memory: WebAssembly.Memory,
		protected readonly renderer: T,
	) {
		super();
		this._register(toDisposable(() => {
			this.renderer.free();
			if (this.media) this.media.canvas.width = 0;
		}));
	}

	protected pixels(source: CanvasImageSource, width: number, height: number) {
		const context = this.media ??= this.context.canvas.ownerDocument.createElement('canvas').getContext('2d', { willReadFrequently: true }) ?? undefined;
		if (!context) throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.'));
		if (context.canvas.width !== width) context.canvas.width = width;
		if (context.canvas.height !== height) context.canvas.height = height;
		context.globalCompositeOperation = 'copy';
		context.drawImage(source, 0, 0, width, height);
		return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
	}

	async loadImages(versions: ReadonlySet<string>, images: ReadonlyMap<string, CanvasImage>, signal?: AbortSignal): Promise<void> {
		for (const version of versions) {
			signal?.throwIfAborted();
			const source = images.get(version);
			if (!source) throw new Error('Missing canvas media');
			const image = this.context.canvas.ownerDocument.createElement('img');
			image.src = source.url;
			const cancel = signal && subscribeCancellation(signal, () => image.removeAttribute('src'));
			try {
				await image.decode();
				if (this.isDisposed) return;
				signal?.throwIfAborted();
				this.setImage(version, image);
			} finally {
				cancel?.dispose();
			}
		}
	}

	setImage(version: string, image: HTMLImageElement | ImageBitmap): void {
		const { width, height } = image;
		try {
			this.renderer.setImage(version, width, height, this.pixels(image, width, height));
		} finally {
			// Still images are retained in Rust. Only video needs a persistent upload buffer.
			if (this.media) this.media.canvas.width = 0;
		}
	}

	protected present(region: Uint32Array | undefined): void {
		if (!region) return;
		const [address, x, y, width, height] = region;
		// WASM can grow its memory on the next call. Present the borrowed view synchronously.
		const data = new Uint8ClampedArray(this.memory.buffer, address, width * height * 4);
		this.context.putImageData(new (getWindow(this.context.canvas).ImageData)(data, width, height), x, y);
	}
}

/** One retained Rust surface per target. */
export class CanvasRenderer extends CanvasSurface<NativeRenderer> {
	static async create(context: CanvasRenderingContext2D, root: CanvasShape, size: { width: number; height: number; }, caption?: string): Promise<CanvasRenderer> {
		const [module, scene] = await Promise.all([loadCanvasRenderer(), resolveCanvasScene(root)]);
		return new CanvasRenderer(context, module, scene, size, caption);
	}

	static async renderStill(context: CanvasRenderingContext2D, shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImage>, bounds: CanvasBounds, signal?: AbortSignal, background?: string): Promise<void> {
		const [module, scene] = await Promise.all([loadCanvasRenderer(), resolveCanvasStill(shapes, bounds)]);
		signal?.throwIfAborted();
		using renderer = new CanvasRenderer(context, module, scene.root, bounds);
		if (scene.versions.size) await renderer.loadImages(scene.versions, images, signal);
		signal?.throwIfAborted();
		renderer.render(0, background);
		if (scene.text.length) {
			const canvas = context.canvas;
			canvas.textContent = scene.text.join('\n');
			canvas.setAttribute('role', 'img');
			canvas.setAttribute('aria-label', canvas.textContent);
		}
	}

	private constructor(
		context: CanvasRenderingContext2D,
		{ bindings, memory }: RenderEngine,
		scene: object, size: { width: number; height: number; }, caption?: string,
	) {
		const { width, height } = context.canvas;
		super(context, memory, new bindings.CanvasRenderer(JSON.stringify(scene), size.width, size.height, width, height, caption));
	}

	setVideo(layer: string, source: HTMLVideoElement): void {
		const { videoWidth, videoHeight } = source;
		const { width, height } = this.context.canvas;
		const scale = Math.min(1, Math.max(width, height) / Math.max(videoWidth, videoHeight));
		const w = Math.max(1, Math.round(videoWidth * scale)), h = Math.max(1, Math.round(videoHeight * scale));
		this.renderer.setVideo(layer, w, h, this.pixels(source, w, h));
	}

	render(time: number, background?: string): void {
		this.present(this.renderer.render(time, background));
	}
}

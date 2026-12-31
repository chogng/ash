import { getWindow } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { resolveCanvasScene } from './canvasScene.js';

async function initialize() {
	const bindings = await import('../../../../../../../.build/canvas-render/web/ash_canvas_render.js');
	const { memory } = await bindings.default();
	return { bindings, memory };
}

let loading: ReturnType<typeof initialize> | undefined;

function engine() {
	return loading ??= initialize().catch(error => { loading = undefined; throw error; });
}

type RenderEngine = Awaited<ReturnType<typeof initialize>>;

/** One retained Rust surface per target. The browser only decodes inputs and presents pixels. */
export class CanvasRenderer extends Disposable {
	private media?: CanvasRenderingContext2D;

	static async create(context: CanvasRenderingContext2D, root: CanvasShape, size: { width: number; height: number; }, caption?: string): Promise<CanvasRenderer> {
		const [{ bindings, memory }, scene] = await Promise.all([engine(), resolveCanvasScene(root)]);
		const { width, height } = context.canvas;
		const renderer = new bindings.CanvasRenderer(JSON.stringify(scene), size.width, size.height, width, height, caption);
		return new CanvasRenderer(context, renderer, memory);
	}

	private constructor(
		private readonly context: CanvasRenderingContext2D,
		private readonly renderer: InstanceType<RenderEngine['bindings']['CanvasRenderer']>,
		private readonly memory: WebAssembly.Memory,
	) {
		super();
		this._register(toDisposable(() => renderer.free()));
	}

	private pixels(source: CanvasImageSource, width: number, height: number) {
		const context = this.media ??= this.context.canvas.ownerDocument.createElement('canvas').getContext('2d', { willReadFrequently: true }) ?? undefined;
		if (!context) throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.'));
		if (context.canvas.width !== width) context.canvas.width = width;
		if (context.canvas.height !== height) context.canvas.height = height;
		context.globalCompositeOperation = 'copy';
		context.drawImage(source, 0, 0, width, height);
		return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
	}

	setImage(version: string, image: HTMLImageElement | ImageBitmap): void {
		const { width, height } = image;
		this.renderer.setImage(version, width, height, this.pixels(image, width, height));
	}

	setVideo(layer: string, source: HTMLVideoElement): void {
		const { videoWidth, videoHeight } = source;
		const { width, height } = this.context.canvas;
		const scale = Math.min(1, Math.max(width, height) / Math.max(videoWidth, videoHeight));
		const w = Math.max(1, Math.round(videoWidth * scale)), h = Math.max(1, Math.round(videoHeight * scale));
		this.renderer.setVideo(layer, w, h, this.pixels(source, w, h));
	}

	render(time: number, background?: string): void {
		const region = this.renderer.render(time, background);
		if (!region) return;
		const [address, x, y, width, height] = region;
		// WASM can grow its memory on the next call. Present the borrowed view synchronously.
		const data = new Uint8ClampedArray(this.memory.buffer, address, width * height * 4);
		this.context.putImageData(new (getWindow(this.context.canvas).ImageData)(data, width, height), x, y);
	}
}

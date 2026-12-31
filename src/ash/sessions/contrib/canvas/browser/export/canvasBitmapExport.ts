import { loadCanvasRenderer } from '../rendering/canvasRenderer.js';
import type { CanvasDocument } from '../../common/model/canvasDocument.js';
import { encodeCanvasBitmap, type CanvasImageSource } from '../rendering/canvasMedia.js';
import { renderCanvasStill } from '../rendering/canvasRaster.js';
import { canvasExportBounds } from '../rendering/canvasRenderBounds.js';

export async function renderCanvasSnapshot(owner: Document, document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource>, options: {
	readonly margin?: number;
	readonly transparent?: boolean;
	readonly type?: 'image/png' | 'image/jpeg';
	readonly signal?: AbortSignal;
} = {}) {
	const { signal } = options;
	signal?.throwIfAborted();
	await loadCanvasRenderer();
	signal?.throwIfAborted();
	const bounds = canvasExportBounds(document.shapes, options.margin);
	const { width, height } = bounds;
	// Two pixels per design unit, subject to the bitmap budget for large boards.
	const scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(32 * 1024 * 1024 / (width * height)));
	const background = options.transparent ? undefined : document.background ?? '#ffffff';
	const canvas = await renderCanvasStill(owner, document.shapes, images, bounds, scale, signal, background);
	try {
		const bytes = await encodeCanvasBitmap(canvas, options.type);
		signal?.throwIfAborted();
		return { bytes, width: canvas.width, height: canvas.height, bounds };
	} finally {
		// Long decks should not retain a full-resolution backing store per page.
		canvas.width = 0;
	}
}

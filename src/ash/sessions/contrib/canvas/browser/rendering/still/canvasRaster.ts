import { localize } from '../../../../../../nls.js';
import type { CanvasBounds } from '../../../common/canvasGeometry.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import type { CanvasImageSource } from '../canvasMedia.js';
import { canvasExportBounds } from '../canvasRenderBounds.js';
import { CanvasRenderer, loadCanvasRenderer } from '../canvasRenderer.js';

type Images = ReadonlyMap<string, CanvasImageSource>;

/** Render one world-space window and release the Rust surface before encoding or displaying it. */
export async function renderCanvasStill(owner: Document, shapes: readonly CanvasShape[], images: Images, bounds: CanvasBounds, scale: number, signal?: AbortSignal, background?: string): Promise<HTMLCanvasElement> {
	signal?.throwIfAborted();
	const canvas = owner.createElement('canvas');
	canvas.width = Math.max(1, Math.round(bounds.width * scale));
	canvas.height = Math.max(1, Math.round(bounds.height * scale));
	const context = canvas.getContext('2d');
	if (!context) throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.'));
	await CanvasRenderer.renderStill(context, shapes, images, bounds, signal, background);
	return canvas;
}

export async function renderCanvasThumbnail(owner: Document, shapes: readonly CanvasShape[], images: Images, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	await loadCanvasRenderer();
	const bounds = canvasExportBounds(shapes);
	const scale = Math.min(640 / bounds.width, 360 / bounds.height);
	const canvas = await renderCanvasStill(owner, shapes, images, bounds, scale, signal);
	signal.throwIfAborted();
	return canvas.toDataURL();
}

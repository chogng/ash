import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ImageResource } from '../../../../../base/browser/image.js';
import type { CanvasAssetVersion, CanvasDocument, CanvasVideoSource } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes, getCanvasImage } from '../../common/model/canvasShapes.js';
import { getWindow } from '../../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../../base/browser/fileAccess.js';
import { localize } from '../../../../../nls.js';

export interface CanvasImageSource {
	readonly url: string;
	/** Embedded image for SVG filter sources, which cannot load blob URLs. */
	readonly embeddedUrl?: string;
	readonly width: number;
	readonly height: number;
}

/** Preview URLs belong to one view; original bytes remain in the document working copy. */
export class CanvasMediaPreview extends Disposable {
	private readonly embedded = new WeakMap<ImageResource, string>();
	private readonly urls = this._register(new DisposableMap<string, ImageResource>());

	public getSources(document: CanvasDocument, read: (version: CanvasAssetVersion) => Uint8Array): ReadonlyMap<string, CanvasImageSource> {
		const sources = new Map<string, CanvasImageSource>();
		const shapes = flattenCanvasShapes(document.shapes);
		const needsEmbedded = shapes.some(shape => shape.blendMode === 'plus-darker' || !!shape.effects);
		const used = new Set<string>();
		for (const shape of shapes) {
			if (shape.kind !== 'image') { continue; }
			const { version } = getCanvasImage(document, shape)!;
			used.add(version.sha256);
			let resource = this.urls.get(version.sha256);
			if (!resource) {
				resource = new ImageResource(read(version), version.mediaType);
				this.urls.set(version.sha256, resource);
			}
			if (needsEmbedded && !this.embedded.has(resource)) { this.embedded.set(resource, `data:${version.mediaType};base64,${encodeBase64(VSBuffer.wrap(read(version)))}`); }
			sources.set(shape.assetVersionId, { url: resource.url, ...(needsEmbedded ? { embeddedUrl: this.embedded.get(resource) } : {}), width: version.width, height: version.height });
		}
		for (const [key] of this.urls) { if (!used.has(key)) { this.urls.deleteAndDispose(key); } }
		return sources;
	}
}

async function rasterize(owner: Document, source: HTMLImageElement | HTMLVideoElement, width: number, height: number, background?: string): Promise<Uint8Array> {
	const canvas = owner.createElement('canvas');
	canvas.width = Math.max(1, Math.round(width));
	canvas.height = Math.max(1, Math.round(height));
	const context = canvas.getContext('2d');
	if (!context) { throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.')); }
	if (background) {
		context.fillStyle = background;
		context.fillRect(0, 0, canvas.width, canvas.height);
	}
	context.drawImage(source, 0, 0, canvas.width, canvas.height);
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
	if (!blob) { throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.')); }
	return new Uint8Array(await blob.arrayBuffer());
}

export async function renderCanvasPng(owner: Document, svg: string, background = '#ffffff'): Promise<Uint8Array> {
	return (await renderCanvasSnapshot(owner, svg, background)).bytes;
}

// A self-contained data URL keeps foreignObject text readable during rasterization.
export function decodeCanvasSvg(image: HTMLImageElement, svg: string): Promise<void> {
	image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
	return image.decode();
}

export async function renderCanvasSnapshot(owner: Document, svg: string, background = '#ffffff') {
	const image = owner.createElement('img');
	await decodeCanvasSvg(image, svg);
	const { naturalWidth: width, naturalHeight: height } = image;
	// Use two pixels per design unit unless a large board would exceed the bitmap budget.
	const scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(32 * 1024 * 1024 / (width * height)));
	const bytes = await rasterize(owner, image, width * scale, height * scale, background);
	return { bytes, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function attachCanvasVideo(video: HTMLVideoElement, bytes: Uint8Array, type: CanvasVideoSource['mediaType']) {
	const { url, registration } = createObjectUrl(getWindow(video), new Blob([VSBuffer.wrap(bytes).buffer], { type }));
	video.src = url.href;
	return toDisposable(() => {
		video.pause();
		video.removeAttribute('src');
		video.load();
		registration.dispose();
	});
}

export function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal, timeout = 15000): Promise<void> {
	signal.throwIfAborted();
	const controller = new AbortController();
	const options = { signal: controller.signal };
	return new Promise<void>((resolve, reject) => {
		const fail = () => reject(new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')));
		if (video.error) { fail(); return; }
		video.addEventListener(event, () => resolve(), options);
		video.addEventListener('error', fail, options);
		signal.addEventListener('abort', () => reject(signal.reason), options);
		AbortSignal.timeout(timeout).addEventListener('abort', fail, options);
	}).finally(() => controller.abort());
}

export async function videoPoster(owner: Document, bytes: Uint8Array, type: CanvasVideoSource['mediaType'], signal: AbortSignal) {
	signal.throwIfAborted();
	const video = owner.createElement('video');
	video.muted = true;
	video.preload = 'auto';
	using resource = attachCanvasVideo(video, bytes, type);
	await waitForVideo(video, 'loadeddata', signal, 30000);
	const { videoWidth: width, videoHeight: height } = video;
	if (!width || !height) { throw new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')); }
	const scale = Math.min(1, 1920 / Math.max(width, height));
	return { width, height, duration: video.duration, poster: await rasterize(owner, video, width * scale, height * scale) };
}

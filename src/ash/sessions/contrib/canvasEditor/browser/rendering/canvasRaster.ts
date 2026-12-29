import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasVideoSource } from '../../common/model/canvasDocument.js';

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

export async function renderCanvasSnapshot(owner: Document, svg: string, background = '#ffffff') {
	const image = owner.createElement('img');
	// A self-contained data URL keeps the SVG's foreignObject text readable by the canvas.
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	await image.decode();
	const { naturalWidth: width, naturalHeight: height } = image;
	// Use two pixels per design unit unless a large board would exceed the bitmap budget.
	const scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(32 * 1024 * 1024 / (width * height)));
	const bytes = await rasterize(owner, image, width * scale, height * scale, background);
	return { bytes, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function attachCanvasVideo(video: HTMLVideoElement, bytes: Uint8Array, type: CanvasVideoSource['mediaType']) {
	const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
	video.src = url;
	return toDisposable(() => {
		video.pause();
		video.removeAttribute('src');
		video.load();
		URL.revokeObjectURL(url);
	});
}

export async function videoPoster(owner: Document, bytes: Uint8Array, type: CanvasVideoSource['mediaType'], signal: AbortSignal) {
	signal.throwIfAborted();
	const video = owner.createElement('video');
	video.muted = true;
	video.preload = 'auto';
	const resource = attachCanvasVideo(video, bytes, type);
	const cleanup = new AbortController();
	try {
		await new Promise<void>((resolve, reject) => {
			const options = { signal: cleanup.signal };
			const failed = () => reject(new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')));
			video.addEventListener('loadeddata', () => resolve(), options);
			video.addEventListener('error', failed, options);
			signal.addEventListener('abort', () => reject(signal.reason), options);
			AbortSignal.timeout(30000).addEventListener('abort', failed, options);
		});
		const { videoWidth: width, videoHeight: height } = video;
		if (!width || !height) { throw new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')); }
		const scale = Math.min(1, 1920 / Math.max(width, height));
		return { width, height, duration: video.duration, poster: await rasterize(owner, video, width * scale, height * scale) };
	} finally {
		cleanup.abort();
		resource.dispose();
	}
}

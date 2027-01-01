import { byteSource, collectBytes } from '../../../../../base/common/byteStream.js';
import type { IStillProcessingService } from '../../../../../platform/media/common/stillProcessing.js';
import { NativeBoard } from '../../common/model/canvasNativeBoard.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { LRUCachedFunction } from '../../../../../base/common/cache.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { imageDataUrl, ImageResource } from '../../../../../base/browser/image.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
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

/** A video and its poster are separate files in the same editable asset version. */
export async function createCanvasAssetVersion(
	{ id, width, height, mediaType }: Pick<CanvasAssetVersion, 'id' | 'width' | 'height' | 'mediaType'>,
	bytes: Uint8Array,
	video?: { mediaType: CanvasVideoSource['mediaType']; bytes: Uint8Array; },
): Promise<CanvasAssetVersion> {
	const sha256 = await artifactDigest(bytes);
	const version = { id, width, height, mediaType, sha256, path: `assets/${sha256}` };
	if (!video) return version;
	const hash = await artifactDigest(video.bytes);
	return { ...version, video: { mediaType: video.mediaType, sha256: hash, path: `assets/${hash}` } };
}

/** Share one URL per media file and one source per pinned version across all editor surfaces. */
export class CanvasMediaPreview extends Disposable {
	private readonly urls = this._register(new DisposableMap<string, ImageResource>());
	private readonly embedded = new WeakMap<ImageResource, string>();

	constructor(private readonly read: (version: CanvasAssetVersion) => Uint8Array) {
		super();
	}

	readonly sources = new LRUCachedFunction((document: CanvasDocument) => CanvasMediaPreview.getSources(document, this.read, this));

	/** Exports and external library documents need self-contained URLs, independent of the editor lifetime. */
	static getSources(document: CanvasDocument, read: (version: CanvasAssetVersion) => Uint8Array, preview?: CanvasMediaPreview): ReadonlyMap<string, CanvasImageSource> {
		const sources = new Map<string, CanvasImageSource>();
		const shapes = NativeBoard.get(document.shapes)?.images ?? flattenCanvasShapes(document.shapes);
		const needsEmbedded = preview && shapes.some(shape => shape.blendMode === 'plus-darker' || !!shape.effects);
		const used = new Set<string>();
		for (const shape of shapes) {
			if (shape.kind !== 'image' || sources.has(shape.assetVersionId)) continue;
			const { version } = getCanvasImage(document, shape)!;
			const { id, sha256, mediaType, width, height } = version;
			const embed = () => imageDataUrl(read(version), mediaType);
			if (!preview) {
				sources.set(id, { url: embed(), width, height });
				continue;
			}
			used.add(sha256);
			let resource = preview.urls.get(sha256);
			if (!resource) {
				resource = new ImageResource(read(version), mediaType);
				preview.urls.set(sha256, resource);
			}
			if (needsEmbedded && !preview.embedded.has(resource)) preview.embedded.set(resource, embed());
			sources.set(id, { url: resource.url, ...(needsEmbedded ? { embeddedUrl: preview.embedded.get(resource) } : {}), width, height });
		}
		if (preview) for (const [key] of preview.urls) if (!used.has(key)) preview.urls.deleteAndDispose(key);
		return sources;
	}
}

export async function encodeCanvasBitmap(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Uint8Array> {
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.95));
	if (!blob) { throw new Error(localize('sessions.design.exportFailed', 'Could not export the design.')); }
	return new Uint8Array(await blob.arrayBuffer());
}

export function attachCanvasVideo(video: HTMLVideoElement, bytes: Uint8Array | Blob, type: CanvasVideoSource['mediaType']) {
	const { url, registration } = createObjectUrl(getWindow(video), bytes instanceof Blob ? bytes : new Blob([VSBuffer.wrap(bytes).buffer], { type }));
	video.src = url.href;
	return toDisposable(() => {
		video.pause();
		video.removeAttribute('src');
		video.load();
		registration.dispose();
	});
}

export function waitForVideo(video: HTMLVideoElement, event: 'loadedmetadata' | 'loadeddata' | 'seeked', signal: AbortSignal, timeout = 15000): Promise<void> {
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

export async function videoPoster(owner: Document, bytes: Uint8Array, type: CanvasVideoSource['mediaType'], signal: AbortSignal, native?: IStillProcessingService) {
	signal.throwIfAborted();
	const video = owner.createElement('video');
	video.muted = true;
	// For large videos reading only the first frame locally avoids uploading the entire clip.
	const useNative = native && bytes.byteLength <= 16 * 1024 * 1024;
	video.preload = useNative ? 'metadata' : 'auto';
	using resource = attachCanvasVideo(video, bytes, type);
	await waitForVideo(video, useNative ? 'loadedmetadata' : 'loadeddata', signal, 30000);
	const { videoWidth: width, videoHeight: height } = video;
	if (!width || !height) { throw new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')); }
	const scale = Math.min(1, 1920 / Math.max(width, height));
	const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
	if (useNative) {
		const source = { type: 'videoPoster' as const, mediaType: type, sha256: await artifactDigest(bytes) };
		const output = await native.render({ ...size, source }, async () => byteSource(bytes), signal).catch(() => {
			signal.throwIfAborted();
			// Unpackaged development hosts may lack the private video decoder.
			return undefined;
		});
		if (output) {
			try { return { width, height, duration: video.duration, poster: await collectBytes(output) }; }
			finally { await output.dispose(); }
		}
		video.preload = 'auto';
		if (video.readyState < video.HAVE_CURRENT_DATA) await waitForVideo(video, 'loadeddata', signal, 30000);
	}
	const canvas = owner.createElement('canvas');
	canvas.width = size.width;
	canvas.height = size.height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.'));
	context.drawImage(video, 0, 0, canvas.width, canvas.height);
	return { width, height, duration: video.duration, poster: await encodeCanvasBitmap(canvas) };
}

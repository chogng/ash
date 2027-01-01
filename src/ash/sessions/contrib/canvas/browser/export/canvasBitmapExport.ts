import { collectBytes, type IByteSource } from '../../../../../base/common/byteStream.js';
import type { IStillProcessingService, StillOutput } from '../../../../../platform/media/common/stillProcessing.js';
import { loadCanvasRenderer } from '../rendering/canvasRenderer.js';
import { isVisible } from '../../common/model/canvasShapes.js';
import type { CanvasAssetVersion, CanvasDocument, CanvasShape } from '../../common/model/canvasDocument.js';
import { encodeCanvasBitmap, type CanvasImageSource } from '../rendering/canvasMedia.js';
import { renderCanvasStill } from '../rendering/still/canvasRaster.js';
import { resolveCanvasStill } from '../rendering/canvasScene.js';
import { canvasExportBounds } from '../rendering/canvasRenderBounds.js';

interface BitmapOptions {
	readonly margin?: number;
	readonly transparent?: boolean;
	readonly thumbnail?: boolean;
	readonly type?: 'image/png' | 'image/jpeg';
	readonly signal?: AbortSignal;
	readonly report?: (progress: number) => void;
	readonly native?: {
		readonly stillProcessor?: IStillProcessingService;
		mediaSource(version: CanvasAssetVersion): Promise<IByteSource>;
	};
}

type Images = ReadonlyMap<string, CanvasImageSource>;

// A slide or a component can have a single root and hundreds of paint
// operations. Count visible work up to the cutoff without flattening the tree.
function denseDrawing(shapes: readonly CanvasShape[]): boolean {
	let remaining = 256;
	const visit = (shape: CanvasShape): boolean => isVisible(shape)
		&& (--remaining === 0 || 'children' in shape && shape.children.some(visit));
	return shapes.some(visit);
}

/** Pin the draw tree and asset versions before the first upload. No editor
 * metadata, object URLs or paths go into the native scene. */
export async function generateCanvasSnapshot(owner: Document, document: CanvasDocument, images: Images | (() => Images), options: BitmapOptions = {}) {
	const { signal = new AbortController().signal, native } = options;
	signal.throwIfAborted();
	// Export bounds include measured, untruncated text.
	await loadCanvasRenderer();
	signal.throwIfAborted();
	const bounds = canvasExportBounds(document.shapes, options.margin);
	const { width, height } = bounds;
	const scale = options.thumbnail ? Math.min(640 / width, 360 / height)
		: Math.min(2, 8192 / width, 8192 / height, Math.sqrt(32 * 1024 * 1024 / (width * height)));
	const background = options.transparent ? undefined : document.background ?? '#ffffff';
	const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
	// Small stills take less than one frame locally. Bound synchronous paint for
	// large surfaces and dense boards, independent of whether a progress UI exists.
	if (native?.stillProcessor && (size.width * size.height >= 1024 * 1024 || denseDrawing(document.shapes))) {
		const { root, versions } = await resolveCanvasStill(document.shapes, bounds);
		signal.throwIfAborted();
		const byHash = new Map<string, CanvasAssetVersion>();
		const references: { id: string; sha256: string; }[] = [];
		for (const asset of document.assets) {
			for (const version of asset.versions) {
				if (!versions.has(version.id)) continue;
				byHash.set(version.sha256, version);
				references.push({ id: version.id, sha256: version.sha256 });
			}
		}
		if (references.length !== versions.size) throw new Error('Missing still image version');
		const output = await native.stillProcessor.render({
			...size, source: {
				type: 'drawing', root, viewWidth: width, viewHeight: height, images: references,
				format: options.type === 'image/jpeg' ? 'jpeg' : 'png', background
			},
		}, hash => native.mediaSource(byHash.get(hash)!), signal, options.report);
		if (output) return { ...size, bounds, data: output as StillOutput | Uint8Array };
	}
	signal.throwIfAborted();
	const canvas = await renderCanvasStill(owner, document.shapes, typeof images === 'function' ? images() : images, bounds, scale, signal, background);
	try {
		const data = await encodeCanvasBitmap(canvas, options.type);
		signal.throwIfAborted();
		return { ...size, bounds, data };
	} finally {
		canvas.width = 0;
	}
}

export async function renderCanvasSnapshot(owner: Document, document: CanvasDocument, images: Images | (() => Images), options: BitmapOptions = {}) {
	const { data, ...size } = await generateCanvasSnapshot(owner, document, images, options);
	if (data instanceof Uint8Array) return { ...size, bytes: data };
	try {
		return { ...size, bytes: await collectBytes(data) };
	} finally {
		await data.dispose();
	}
}

import { Disposable, DisposableMap, DisposableStore, Emitter, type IDisposable, MutableDisposable, raceCancellationError, toDisposable } from '../../../sdk/builtin-editor/base.js';
import { type PdfPage, type PdfRasterImage, type PdfRasterRegion, type PdfRect, type PdfRegionRaster } from '../../../sdk/builtin-editor/pdf.js';
import { addDisposableListener, getWindow, h, scheduleAtNextAnimationFrame } from '../../../sdk/builtin-editor/ui.js';
import type { PdfAnnotationPatch } from './pdfDocumentModel.js';
import { getPdfDetailEditRegion, getPdfRasterDetails, getPdfViewportDetail, getPdfZoomRaster, pdfZoomOutRasterScale, pdfRasterEncloses, pdfRasterIntersects, projectPdfZoomBounds, splitPdfRasterRegion, type PdfRasterDetail, type PdfZoomProjection, type PdfZoomRaster } from './pdfRasterDetail.js';
import type { PdfRasterWorkerClient } from './pdfRasterWorkerClient.js';
import { PdfTextLayerRenderer } from './pdfTextLayer.js';
import { PdfTextSelection } from './pdfTextSelection.js';

type PdfPagePreviewGeometry = Pick<PdfPage, 'widthPoints' | 'heightPoints'>;

export interface PdfThumbnail extends PdfPagePreviewGeometry {
	readonly image: HTMLImageElement;
}

export interface PdfPagePreview extends PdfPagePreviewGeometry {
	readonly canvas: HTMLCanvasElement;
	readonly annotationVersion?: number;
}

type RasterSurface = HTMLImageElement | HTMLCanvasElement;

/** Keep edits on the raster's pixel grid throughout resizing, caching and remounting. */
class DecodedRaster<T extends RasterSurface = RasterSurface> extends Disposable {
	private readonly width: number;
	private readonly height: number;
	public readonly pixelWidth: number;
	public readonly pixelHeight: number;
	public pixels?: HTMLCanvasElement;

	constructor(readonly image: T, readonly originalVersion: number | undefined, resource: IDisposable) {
		super();
		this._register(resource);
		const pixelRatio = getWindow(image).devicePixelRatio;
		this.pixelWidth = 'naturalWidth' in image ? image.naturalWidth : image.width;
		this.pixelHeight = 'naturalHeight' in image ? image.naturalHeight : image.height;
		this.width = Math.max(1, this.pixelWidth / pixelRatio);
		this.height = Math.max(1, this.pixelHeight / pixelRatio);
		image.style.width = `${this.width}px`;
		image.style.height = `${this.height}px`;
	}

	public scale(width: number, height: number): void {
		this.image.style.transform = `scale(${width / this.width}, ${height / this.height})`;
		if (this.pixels) { this.pixels.style.transform = this.image.style.transform; }
	}

	public patch(image: RasterSurface | undefined, { x, y, width, height }: PdfRasterRegion): void {
		if (!image) {
			// Expose the original pixels in place, keeping the rest of the layer mounted.
			this.pixels?.getContext('2d')?.clearRect(x, y, width, height);
			return;
		}
		if (!this.pixels) {
			this.pixels = h(this.image.ownerDocument, 'canvas', {
				className: 'ash-sessions-pdf-annotation-pixels',
				properties: { width: this.pixelWidth, height: this.pixelHeight },
			});
			this.pixels.style.cssText = this.image.style.cssText;
			this.image.after(this.pixels);
		}
		const context = this.pixels.getContext('2d');
		if (!context) { throw new Error('PDF edit canvas is unavailable'); }
		context.drawImage(image, x, y);
	}

	public mount(parent: HTMLElement, before: RasterSurface | null): void {
		parent.insertBefore(this.image, before);
		if (this.pixels) { this.image.after(this.pixels); }
	}

	public detach(): void {
		this.image.remove();
		this.pixels?.remove();
	}

	public override dispose(): void {
		this.pixels?.remove();
		super.dispose();
	}
}

type DecodedDetail = DecodedRaster & { readonly detail: PdfRasterDetail; };
type RasterRetention = {
	readonly coversViewport: boolean;
	readonly physicalDimension: number;
	readonly zoomingOut: boolean;
	readonly reuseCached: boolean;
};
const zoomCachePixels = 18 * 1024 * 1024;
const maxZoomCacheTiles = 8;
const maxZoomOutFallbackTiles = 12;
const maxCachedPreviewDimension = 320;

/** Owns one page's raster and selectable text in both reading modes. */
export class PdfPageView extends Disposable {
	/** Hosts may place, size and listen to this stable root; its content belongs to the page. */
	public readonly domNode: HTMLElement;
	private readonly rasterLayer: HTMLElement;
	private readonly patchLifetime = new AbortController();
	private annotationRequest: AbortController | undefined;
	private readonly raster = this._register(new MutableDisposable<DecodedRaster<HTMLImageElement>>());
	private readonly decoding = this._register(new MutableDisposable<IDisposable>());
	private readonly details = this._register(new DisposableMap<string, DecodedDetail>());
	// Decoded zoom-in tiles stay detached until every visible page can switch.
	private readonly stagedDetails = this._register(new DisposableMap<string, DecodedDetail>());
	private stagingZoom = false;
	private readonly zoomCache = this._register(new DisposableMap<string, DecodedDetail>());
	private readonly fittedDetailKeys = new Set<string>();
	private cachedPixels = 0;
	private wheelPreview = false;
	private width = 0;
	private height = 0;
	private readonly detailTargets = new Set<string>();
	private detailTargetsCoverViewport = true;
	private zoomRaster: PdfZoomRaster | undefined;
	private readonly textLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly findLayer = this._register(new MutableDisposable<IDisposable>());
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChangeText = this.changed.event;
	private textLayer: HTMLElement | undefined;
	private textSelection: PdfTextSelection | undefined;
	private snapshot: PdfPage | undefined;
	private preview: PdfPagePreview | undefined;
	private generation = 0;
	public dimension = 1600;
	public get page(): PdfPage | undefined { return this.snapshot; }
	public get geometry(): Pick<PdfPage, 'widthPoints' | 'heightPoints'> | undefined { return this.preview ?? this.snapshot; }
	public get previewDimension(): number { return this.preview ? Math.max(this.preview.canvas.width, this.preview.canvas.height) : 0; }
	public get preparedLanding(): PdfZoomRaster | undefined { return this.snapshot ? undefined : this.zoomRaster; }
	public get wholePageDetailDimension(): number {
		const raster = this.zoomRaster;
		return raster?.details.length === 1 && raster.bounds.width === 1 && raster.bounds.height === 1
			? raster.dimension : 0;
	}
	public hasDetailAtDensity(dimension: number): boolean {
		for (const [, raster] of this.details) {
			if (raster.detail.dimension >= dimension) { return true; }
		}
		return false;
	}
	public get hasText(): boolean { return this.textSelection !== undefined; }
	public selectionBounds(range: Range): PdfRect | undefined { return this.textSelection?.getBounds(range); }

	constructor(document: Document, handlers: {
		pointerDown(event: PointerEvent): void;
		pointerMove(event: PointerEvent): void;
		pointerUp(event: PointerEvent): void;
		pointerCancel(): void;
	}, private readonly readRegion: (page: PdfPage, dimension: number, region: PdfRasterRegion, signal: AbortSignal) => Promise<PdfRegionRaster | undefined>,
		private readonly rasterWorker: PdfRasterWorkerClient,
		private readonly attachFindLayer?: (parent: HTMLElement, page: number) => IDisposable) {
		super();
		this.domNode = h(document, 'div', { className: 'ash-sessions-pdf-stage' });
		this.rasterLayer = h(document, 'div', { className: 'ash-sessions-pdf-rasters', attributes: { 'aria-hidden': 'true' } });
		this.domNode.append(this.rasterLayer);
		this._register(addDisposableListener(this.domNode, 'pointerdown', handlers.pointerDown));
		this._register(addDisposableListener(this.domNode, 'pointermove', handlers.pointerMove));
		this._register(addDisposableListener(this.domNode, 'pointerup', handlers.pointerUp));
		this._register(addDisposableListener(this.domNode, 'pointercancel', handlers.pointerCancel));
		this._register(toDisposable(() => { this.patchLifetime.abort(); this.annotationRequest?.abort(); this.domNode.remove(); }));
	}

	public setSize(width: number, height: number): void {
		if (width === this.width && height === this.height) { return; }
		this.width = width;
		this.height = height;
		this.domNode.style.width = `${width}px`;
		this.domNode.style.height = `${height}px`;
		if (this.raster.value) { this.scaleRaster(this.raster.value); }
		for (const [, raster] of this.details) { this.scaleRaster(raster, raster.detail.bounds); }
		if (this.textLayer) { this.textLayer.style.transform = `scale(${width / parseFloat(this.textLayer.style.width)})`; }
	}

	public setWheelPreview(active: boolean): void {
		if (this.wheelPreview === active) { return; }
		this.wheelPreview = active;
		if (!active) {
			for (const [, raster] of this.zoomCache) { raster.detach(); }
		}
	}

	/** Copy the decoded pixels while the sidebar owns the image. Its virtual row can disappear at any time. */
	public showThumbnail(thumbnail: PdfThumbnail): void {
		const preview = this.copyPreview(thumbnail, thumbnail.image, maxCachedPreviewDimension);
		if (preview) { this.showPreview(preview); }
	}

	public async renderPrefetchedPage(image: PdfRasterImage, version: number, signal: AbortSignal): Promise<void> {
		const page = this.snapshot;
		if (!page) { await this.renderPreview(image, signal, version); return; }
		const detail = this.wholePageDetail(image.width, image.height);
		if ((page.annotationVersion ?? 0) !== version || page.widthPoints !== image.widthPoints || page.heightPoints !== image.heightPoints
			|| detail.dimension <= Math.max(this.dimension, this.wholePageDetailDimension)) { return; }
		await this.renderDetail(image.bytes, detail, signal, version);
	}

	public async renderPreview(thumbnail: PdfRasterImage, signal: AbortSignal, annotationVersion?: number): Promise<void> {
		const { bytes, width, height, widthPoints, heightPoints } = thumbnail;
		const generation = this.generation;
		const canPaint = () => generation === this.generation && !this.snapshot && !this.isDisposed && Math.max(width, height) > this.previewDimension;
		if (!canPaint()) { return; }
		signal.throwIfAborted();
		if (!(bytes instanceof Uint8Array)) {
			const canvas = await this.createPixelCanvas(bytes.rgba, width, height, signal);
			if (signal.aborted || !canPaint()) {
				canvas.width = 0;
				signal.throwIfAborted();
				return;
			}
			canvas.classList.add('ash-sessions-pdf-page-thumbnail');
			this.showPreview({ canvas, widthPoints, heightPoints, annotationVersion });
			return;
		}
		const { image, resource } = this.createRaster(bytes);
		try {
			await raceCancellationError(image.decode(), signal);
			signal.throwIfAborted();
			if (canPaint()) {
				const preview = this.copyPreview(thumbnail, image, Infinity);
				if (preview) { this.showPreview(preview); }
			}
		} finally { resource.dispose(); }
	}

	/** Transfers a detached preview to the cache before the full page and its blob URL are released. */
	public capturePreview(): PdfPagePreview | undefined {
		if (this.preview) {
			const preview = this.preview;
			this.clearThumbnail();
			if (Math.max(preview.canvas.width, preview.canvas.height) <= maxCachedPreviewDimension) { return preview; }
			const reduced = this.copyPreview(preview, preview.canvas, maxCachedPreviewDimension);
			preview.canvas.width = 0;
			return reduced;
		}
		const image = this.raster.value?.image;
		const page = this.snapshot;
		if (!image || !page) { return; }
		const preview = this.copyPreview(page, image, maxCachedPreviewDimension);
		const edits = this.raster.value?.pixels;
		if (preview && edits) {
			preview.canvas.getContext('2d')?.drawImage(edits, 0, 0, preview.canvas.width, preview.canvas.height);
		}
		return preview;
	}

	private copyPreview({ widthPoints, heightPoints }: PdfPagePreviewGeometry, source: RasterSurface, maximum: number): PdfPagePreview | undefined {
		const width = 'naturalWidth' in source ? source.naturalWidth : source.width;
		const height = 'naturalHeight' in source ? source.naturalHeight : source.height;
		if (!width || !height) { return; }
		const scale = Math.min(1, maximum / Math.max(width, height));
		const canvas = h(this.domNode.ownerDocument, 'canvas', {
			className: 'ash-sessions-pdf-page-thumbnail',
			properties: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) },
			attributes: { 'aria-hidden': 'true' },
		});
		const context = canvas.getContext('2d');
		if (!context) { return; }
		context.drawImage(source, 0, 0, canvas.width, canvas.height);
		return { canvas, widthPoints, heightPoints };
	}

	public showPreview(preview: PdfPagePreview): void {
		this.clearThumbnail();
		this.preview = preview;
		this.domNode.classList.add('showing-thumbnail');
		this.domNode.prepend(preview.canvas);
	}

	public clearThumbnail(): void {
		if (!this.preview) { return; }
		this.preview.canvas.remove();
		this.preview = undefined;
		this.domNode.classList.remove('showing-thumbnail');
	}

	public clear(): void {
		this.generation++;
		this.annotationRequest?.abort();
		this.clearThumbnail();
		this.clearDetails();
		this.decoding.clear(); this.releaseTextLayer(); this.raster.clear();
		this.snapshot = undefined;
		this.findLayer.clear();
		this.domNode.replaceChildren(this.rasterLayer);
	}

	public async render(page: PdfPage, bytes: Uint8Array, dimension: number, signal?: AbortSignal, deferText = false): Promise<void> {
		const generation = ++this.generation;
		this.annotationRequest?.abort();
		const { image, resource: raster } = this.createRaster(bytes);
		this.decoding.value = raster;
		try {
			// Eviction must release the render queue even while Chromium is still decoding.
			const decoded = image.decode();
			await (signal ? raceCancellationError(decoded, signal) : decoded);
		} catch (error) {
			raster.dispose();
			if (signal?.aborted || this.isDisposed || generation !== this.generation) { return; }
			throw error;
		} finally {
			if (this.decoding.value === raster) { this.decoding.clearAndLeak(); }
		}
		if (signal?.aborted || this.isDisposed || generation !== this.generation) { raster.dispose(); return; }
		const preview = this.preview;
		const matchingPreview = preview?.widthPoints === page.widthPoints && preview.heightPoints === page.heightPoints;
		const sharpPreview = matchingPreview && preview.annotationVersion === (page.annotationVersion ?? 0) && this.previewDimension > dimension ? preview : undefined;
		const landing = matchingPreview
			? this.preparedLanding : undefined;
		const keepLanding = !!landing && landing.details.every(detail => this.details.get(detail.key)?.originalVersion === page.annotationVersion);
		this.clearThumbnail();
		const next = this.prepareRaster(image, raster, page.annotationVersion);
		const previous = this.raster.value?.image;
		if (previous && this.snapshot?.page === page.page && this.snapshot.annotationVersion === page.annotationVersion && this.snapshot.sha256 === page.sha256 && dimension > this.dimension) {
			// Sharpening a page preserves its text selection and annotation controls.
			previous.replaceWith(image);
			this.raster.value = next;
			this.dimension = dimension;
			return;
		}
		this.releaseTextLayer();
		if (!keepLanding) { this.clearDetails(); }
		this.snapshot = page;
		this.dimension = dimension;
		this.domNode.dataset.pageNumber = String(page.page);
		if (keepLanding) { this.rasterLayer.prepend(image); }
		else { this.rasterLayer.replaceChildren(image); }
		this.domNode.replaceChildren(this.rasterLayer);
		this.findLayer.value = this.attachFindLayer?.(this.domNode, page.page);
		this.raster.value = next;
		if (sharpPreview) {
			// The whole-page preview is already decoded. Retain those pixels while
			// the normal snapshot adds selectable text and becomes the editing base.
			const canvas = sharpPreview.canvas;
			canvas.classList.replace('ash-sessions-pdf-page-thumbnail', 'ash-sessions-pdf-page-detail');
			const detail = this.wholePageDetail(canvas.width, canvas.height);
			const ready = this.prepareRaster(canvas, toDisposable(() => { canvas.remove(); canvas.width = 0; }), page.annotationVersion, detail.bounds);
			this.mountDetail(Object.assign(ready, { detail }));
			if (!landing || landing.dimension <= detail.dimension) { this.keepLandingDetail(detail, page.annotationVersion); }
		}
		if (!deferText) { this.ensureTextLayer(); }
	}

	private wholePageDetail(width: number, height: number): PdfRasterDetail {
		const dimension = Math.max(width, height);
		return {
			key: `${dimension}:0:0:${width}:${height}`, dimension,
			region: { x: 0, y: 0, width, height }, bounds: { x: 0, y: 0, width: 1, height: 1 },
		};
	}

	public async applySharedPatch({ previousVersion, page, image }: PdfAnnotationPatch): Promise<boolean> {
		const base = this.snapshot;
		const edit = page.imageRegion;
		if (!base || !edit || base.page !== page.page || previousVersion !== (base.annotationVersion ?? 0)) { return false; }
		try {
			// A split pane can present the same page at another density. Read just its
			// affected base pixels and keep its own glyph geometry and mounted tiles.
			const sameSize = base.width === page.width && base.height === page.height;
			const region = sameSize ? edit : getPdfDetailEditRegion(page, edit, {
				dimension: this.dimension, region: { x: 0, y: 0, width: base.width, height: base.height },
			});
			if (!region) { return false; }
			const bytes = sameSize ? await image : await this.readRegion(page, this.dimension, region, this.patchLifetime.signal);
			if (!bytes || this.snapshot !== base || this.isDisposed) { return false; }
			const updated = {
				...page, width: base.width, height: base.height, imageRegion: region,
				text: base.text, textTruncated: base.textTruncated, characters: base.characters
			};
			await this.renderAnnotationRegion(updated, bytes, region);
			return this.snapshot === updated;
		} catch { return false; }
	}

	public async renderAnnotationRegion(page: PdfPage, bytes: PdfRegionRaster, region: PdfRasterRegion): Promise<void> {
		this.annotationRequest?.abort();
		const request = this.annotationRequest = new AbortController();
		const generation = ++this.generation;
		const base = this.raster.value;
		const resources = new DisposableStore();
		try {
			if (!base || this.snapshot?.page !== page.page) { return; }
			const decode = async (bytes: PdfRegionRaster, region: PdfRasterRegion): Promise<RasterSurface> => {
				const { image, resource } = await this.createRegionRaster(bytes, region, request.signal);
				resources.add(resource);
				if ('naturalWidth' in image && (image.naturalWidth !== region.width || image.naturalHeight !== region.height)) { throw new Error('PDF edit raster dimensions changed'); }
				return image;
			};
			if (base.pixelWidth !== page.width || base.pixelHeight !== page.height) { throw new Error('PDF base raster dimensions changed'); }
			const basePatch = page.annotationVersion !== undefined && base.originalVersion === page.annotationVersion ? undefined : await decode(bytes, region);
			const affected = this.collectPresentedEditRegions(page, region);
			const patches = [];
			for (const { tile, clip } of affected) {
				const local = { ...clip, x: clip.x - tile.detail.region.x, y: clip.y - tile.detail.region.y };
				if (page.annotationVersion !== undefined && tile.originalVersion === page.annotationVersion) {
					patches.push({ tile, image: undefined, local });
					continue;
				}
				const bytes = await this.readRegion(page, tile.detail.dimension, clip, request.signal);
				request.signal.throwIfAborted();
				if (!bytes) { throw new Error('PDF detail region is unavailable'); }
				const image = await decode(bytes, clip);
				patches.push({ tile, image, local });
			}
			if (this.isDisposed || generation !== this.generation) { return; }
			base.patch(basePatch, region);
			for (const { tile, image, local } of patches) {
				const key = tile.detail.key;
				if (this.details.get(key) === tile || this.zoomCache.get(key) === tile) { tile.patch(image, local); }
			}
			this.snapshot = page;
		} catch (error) {
			if (!request.signal.aborted) { throw error; }
		} finally {
			resources.dispose();
			if (this.annotationRequest === request) { this.annotationRequest = undefined; }
		}
	}

	/** Detached tiles can be regenerated on demand. Every presented tile keeps its
	 * original pixels until all the affected regions are ready at their native density. */
	private collectPresentedEditRegions(page: PdfPage, region: PdfRasterRegion): { tile: DecodedDetail; clip: PdfRasterRegion; }[] {
		const affected = [];
		for (const tiles of [this.details, this.zoomCache, this.stagedDetails]) {
			for (const [key, tile] of tiles) {
				const clip = getPdfDetailEditRegion(page, region, tile.detail);
				if (!clip) { continue; }
				if (tile.image.parentElement === this.rasterLayer) {
					for (const part of splitPdfRasterRegion(clip)) { affected.push({ tile, clip: part }); }
				} else {
					if (tiles === this.zoomCache) { this.cachedPixels -= tile.detail.region.width * tile.detail.region.height; }
					tiles.deleteAndDispose(key);
				}
			}
		}
		return affected;
	}

	public clearDetails(): void {
		this.zoomRaster = undefined;
		this.clearPendingZoomDetails();
		this.details.clearAndDisposeAll();
	}

	/** The detached row retains its last painted pixels for a same-position return. */
	public suspendDetails(): void {
		if (!this.snapshot) {
			this.clearDetails();
			return;
		}
		this.clearPendingZoomDetails();
	}

	public get retainedDetailPixels(): number {
		let pixels = 0;
		for (const [, raster] of this.details) {
			// Reserve space for the annotation surface even if a shared edit has yet to arrive.
			pixels += raster.pixelWidth * raster.pixelHeight * 2;
		}
		return pixels;
	}

	private clearPendingZoomDetails(): void {
		this.stagingZoom = false;
		this.stagedDetails.clearAndDisposeAll();
		this.detailTargets.clear();
		this.fittedDetailKeys.clear();
		this.zoomCache.clearAndDisposeAll();
		this.cachedPixels = 0;
	}

	public retainZoomDetails(page: PdfPage, visible: PdfRect, dimension: number, maximumDimension: number, zoom: { readonly active: boolean; readonly prediction?: PdfZoomProjection; readonly warmFit?: boolean; readonly batch: boolean; readonly settledPinchDensity?: number; }): PdfRasterDetail[] {
		const prediction = zoom.prediction;
		const zoomingOut = prediction?.direction === 'out';
		const current = this.zoomRaster;
		// Start the next raster while the previous one still has enough pixels to paint.
		let required = zoom.settledPinchDensity ?? dimension;
		if (zoomingOut) { required = dimension * (pdfZoomOutRasterScale - 0.02); }
		else if (zoom.active && !zoom.batch) { required = Math.min(maximumDimension, dimension * 1.04); }
		let target = visible;
		if (current && zoomingOut) {
			const scale = current.dimension > dimension ? pdfZoomOutRasterScale : current.dimension / dimension;
			target = projectPdfZoomBounds(prediction, scale);
		}
		// Finish a covering batch even if the gesture has moved to a higher
		// density. Otherwise continuous input can starve the first presentation.
		const finishingBatch = zoom.settledPinchDensity === undefined && zoom.batch && this.stagingZoom;
		if (!current || !pdfRasterEncloses(current.bounds, target) || (current.dimension < required && !finishingBatch)) {
			this.zoomRaster = undefined;
			if (zoom.active) {
				const next = getPdfZoomRaster(page, visible, dimension, maximumDimension, {
					prediction,
					warmFit: zoom.warmFit,
				});
				this.zoomRaster = this.findDecodedHandoff(next) ?? next;
			} else if (zoom.settledPinchDensity !== undefined) {
				// At the final scale, prefer a single viewport-aligned crop to a grid
				// of larger tiles that may each have to decode the scan.
				const detail = getPdfViewportDetail(page, visible, dimension);
				if (detail) { this.zoomRaster = { dimension, bounds: detail.bounds, details: [detail] }; }
			}
		}
		const raster = this.zoomRaster;
		if (!raster) {
			const details = getPdfRasterDetails(page, visible, dimension);
			return zoom.batch ? this.stageZoomDetails(details) : this.retainDetails(details, visible);
		}
		if (zoom.warmFit && raster !== current) {
			this.fittedDetailKeys.clear();
			for (const detail of raster.details) { this.fittedDetailKeys.add(detail.key); }
		}
		if (zoom.batch) {
			return this.stageZoomDetails(raster.details.filter(detail => pdfRasterIntersects(detail.bounds, visible)));
		}
		const decoded = [...this.details, ...this.zoomCache];
		const details = raster.dimension > this.dimension ? raster.details
			.filter(detail => pdfRasterIntersects(detail.bounds, visible))
			.map(detail => {
				// A reversal can revisit decoded pixels with a different request
				// key. Reuse a tile if it covers the whole planned region.
				for (const [, { detail: ready }] of decoded) {
					if (ready.dimension >= detail.dimension && pdfRasterEncloses(ready.bounds, detail.bounds)) { return ready; }
				}
				return detail;
			}) : [];
		return this.retainDetails(details, visible, {
			coversViewport: raster.dimension >= dimension && pdfRasterEncloses(raster.bounds, visible),
			physicalDimension: prediction?.physicalDimension ?? dimension,
			zoomingOut,
			reuseCached: prediction !== undefined,
		});
	}

	private findDecodedHandoff(next: PdfZoomRaster): PdfZoomRaster | undefined {
		const bounds = next.handoffBounds;
		if (!bounds || next.details.length !== 1) { return; }
		let ready: PdfRasterDetail | undefined;
		for (const [, { detail }] of [...this.details, ...this.zoomCache]) {
			// Overscan absorbs small anchor changes. A decoded crop only needs
			// to cover the viewport at the handoff, without the new overscan.
			if (detail.dimension >= next.dimension * 0.995 && (!ready || detail.dimension > ready.dimension) && pdfRasterEncloses(detail.bounds, bounds)) {
				ready = detail;
			}
		}
		if (ready) { return { dimension: ready.dimension, bounds: ready.bounds, details: [ready] }; }
	}

	private stageZoomDetails(details: readonly PdfRasterDetail[]): PdfRasterDetail[] {
		this.stagingZoom = true;
		this.detailTargets.clear();
		for (const detail of details) { this.detailTargets.add(detail.key); }
		for (const key of this.stagedDetails.keys()) {
			if (!this.detailTargets.has(key)) { this.stagedDetails.deleteAndDispose(key); }
		}
		return details.filter(({ key }) => !this.details.has(key) && !this.stagedDetails.has(key) && !this.zoomCache.has(key));
	}

	/** Present the complete batch and report whether it satisfies the latest display density. */
	public presentZoomDetails(dimension: number): boolean {
		this.stagingZoom = false;
		const targets = this.detailTargets;
		for (const key of targets) {
			const raster = this.stagedDetails.deleteAndLeak(key);
			if (raster) {
				this.scaleRaster(raster, raster.detail.bounds);
				this.mountDetail(raster);
			} else { this.restoreDetail(key); }
		}
		for (const key of this.details.keys()) {
			if (!targets.has(key)) {
				this.retireDetail(key, dimension);
			}
		}
		// A reversal can leave resident, higher-density crops above the new batch.
		for (const [, raster] of this.zoomCache) { raster.detach(); }
		return !this.zoomRaster || this.zoomRaster.dimension >= dimension;
	}

	private retainDetails(details: readonly PdfRasterDetail[], visible: PdfRect, options?: RasterRetention): PdfRasterDetail[] {
		this.stagingZoom = false;
		this.stagedDetails.clearAndDisposeAll();
		const targets = this.detailTargets;
		targets.clear();
		for (const detail of details) {
			targets.add(detail.key);
			this.restoreDetail(detail.key);
		}
		const coversViewport = options?.coversViewport ?? true;
		this.detailTargetsCoverViewport = coversViewport;
		const missing = details.filter(detail => !this.details.has(detail.key));
		// While a zoom raster arrives in pieces, its newest tile may only cover part
		// of the page. Keep the previous visible pixels underneath it.
		// A zoom-out can replace many sharp tiles with one wider tile. The old
		// tiles still paint at display density while that wider raster arrives.
		let fallbackLimit = details.length;
		if (options?.zoomingOut) { fallbackLimit = maxZoomOutFallbackTiles; }
		else if (this.zoomRaster) { fallbackLimit = Math.max(4, details.length * 2); }
		const needsFallback = missing.length > 0 || !coversViewport;
		const candidates = needsFallback ? [...this.details] : [];
		if (needsFallback && options?.reuseCached) {
			const reusableDimension = options.physicalDimension * (options.zoomingOut ? pdfZoomOutRasterScale : 1);
			for (const entry of this.zoomCache) {
				if (entry[1].detail.dimension >= reusableDimension) { candidates.push(entry); }
			}
		}
		const fallback = new Set(candidates.reverse()
			.filter(([key, { detail }]) => !targets.has(key) && pdfRasterIntersects(detail.bounds, visible))
			.map(([key, { detail }]) => ({ key, score: options ? this.fallbackCoverage(detail, visible, options.physicalDimension) : detail.dimension }))
			.sort((a, b) => b.score - a.score)
			.slice(0, fallbackLimit).map(({ key }) => key));
		if (needsFallback && options) {
			// Keep the fitted raster's edge strips alongside denser center tiles.
			for (const key of this.fittedDetailKeys) {
				const fitted = (this.details.get(key) ?? (options.reuseCached ? this.zoomCache.get(key) : undefined))?.detail;
				if (fitted && fitted.dimension >= options.physicalDimension && pdfRasterIntersects(fitted.bounds, visible)) { fallback.add(key); }
			}
		}
		// Avoid mounting a cached tile that will be retired in the same frame.
		for (const key of fallback) { this.restoreDetail(key); }
		for (const key of this.details.keys()) {
			if (!targets.has(key) && !fallback.has(key)) {
				this.retireDetail(key, details[0]?.dimension ?? 0);
			}
		}
		return missing;
	}

	private fallbackCoverage({ bounds, dimension }: PdfRasterDetail, visible: PdfRect, physicalDimension: number): number {
		const width = Math.min(bounds.x + bounds.width, visible.x + visible.width) - Math.max(bounds.x, visible.x);
		const height = Math.min(bounds.y + bounds.height, visible.y + visible.height) - Math.max(bounds.y, visible.y);
		// A very dense tile at the center may hide only a fraction of the blur.
		return width * height * Math.min(1, dimension / physicalDimension) ** 2;
	}

	private restoreDetail(key: string): void {
		const raster = this.zoomCache.deleteAndLeak(key);
		if (!raster) { return; }
		this.cachedPixels -= raster.detail.region.width * raster.detail.region.height;
		if (raster.image.parentElement === this.rasterLayer) {
			this.details.set(key, raster);
			return;
		}
		this.scaleRaster(raster, raster.detail.bounds);
		this.mountDetail(raster);
	}

	private retireDetail(key: string, nextDimension: number): void {
		const raster = this.details.deleteAndLeak(key);
		if (!raster) { return; }
		const { detail } = raster;
		const pixels = detail.region.width * detail.region.height;
		if ((!this.zoomRaster && detail.dimension >= nextDimension) || pixels > zoomCachePixels) {
			raster.dispose();
			return;
		}
		// Keep decoded coverage at nearby scales for both directions. A rapid
		// reversal can reuse a denser crop before the next request returns.
		// The preview changes a parent transform. Keep resident tiles in the
		// layer so a reversal can reuse their textures without mounting a burst.
		if (!this.wheelPreview) { raster.detach(); }
		this.zoomCache.set(key, raster);
		this.cachedPixels += pixels;
		while (this.cachedPixels > zoomCachePixels || this.zoomCache.size > maxZoomCacheTiles) {
			// The warm fitted raster is split into tiles. Keep its narrow edge
			// tiles alongside the larger ones so it can cover a full reversal.
			const [, narrowest] = [...this.zoomCache].reduce((smallest, candidate) => {
				const [smallestKey, { detail: { bounds: a } }] = smallest;
				const [candidateKey, { detail: { bounds: b } }] = candidate;
				const fitted = this.fittedDetailKeys.has(smallestKey);
				if (fitted !== this.fittedDetailKeys.has(candidateKey)) { return fitted ? candidate : smallest; }
				return b.width * b.height < a.width * a.height ? candidate : smallest;
			});
			this.cachedPixels -= narrowest.detail.region.width * narrowest.detail.region.height;
			this.zoomCache.deleteAndDispose(narrowest.detail.key);
		}
	}

	private mountDetail(next: DecodedDetail): void {
		let sharper: DecodedDetail | undefined;
		const mounted = this.wheelPreview ? [...this.details, ...this.zoomCache] : this.details;
		for (const [, raster] of mounted) {
			if (raster.image.parentElement === this.rasterLayer && raster.detail.dimension > next.detail.dimension
				&& (!sharper || raster.detail.dimension < sharper.detail.dimension)) {
				sharper = raster;
			}
		}
		this.details.set(next.detail.key, next);
		next.mount(this.rasterLayer, sharper?.image ?? null);
	}

	private createRaster(bytes: Uint8Array): { image: HTMLImageElement; resource: IDisposable; } {
		const data = bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes.slice();
		const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }));
		const image = h(this.domNode.ownerDocument, 'img', { properties: { src: url, draggable: false }, attributes: { alt: '', 'aria-hidden': 'true' } });
		return {
			image, resource: toDisposable(() => {
				// Resetting src after detachment can register a Chromium listener retaining the page.
				image.remove();
				URL.revokeObjectURL(url);
			})
		};
	}

	private async createRegionRaster(bytes: PdfRegionRaster, { width, height }: PdfRasterRegion, signal: AbortSignal): Promise<{ image: RasterSurface; resource: IDisposable; }> {
		signal.throwIfAborted();
		if (bytes instanceof Uint8Array) {
			const raster = this.createRaster(bytes);
			try {
				await raceCancellationError(raster.image.decode(), signal);
				return raster;
			} catch (error) {
				raster.resource.dispose();
				throw error;
			}
		}
		const image = await this.createPixelCanvas(bytes.rgba, width, height, signal);
		return { image, resource: toDisposable(() => { image.remove(); image.width = 0; }) };
	}

	private async createPixelCanvas(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, signal: AbortSignal): Promise<HTMLCanvasElement> {
		const image = h(this.domNode.ownerDocument, 'canvas', { properties: { width, height }, attributes: { 'aria-hidden': 'true' } });
		// ImageData conversion does pixel work before its promise resolves.
		// Do that off the renderer and transfer the completed bitmap to the canvas.
		const bitmap = await this.rasterWorker.decode(rgba, width, height, signal);
		try {
			signal.throwIfAborted();
			if (bitmap) {
				const context = image.getContext('bitmaprenderer');
				if (!context) { throw new Error('PDF detail canvas is unavailable'); }
				context.transferFromImageBitmap(bitmap);
			} else {
				const context = image.getContext('2d');
				if (!context) { throw new Error('PDF detail canvas is unavailable'); }
				context.putImageData(new ImageData(rgba, width, height), 0, 0);
			}
			return image;
		} finally {
			bitmap?.close();
		}
	}

	private prepareRaster<T extends RasterSurface>(image: T, resource: IDisposable, version: number | undefined, bounds?: PdfRect): DecodedRaster<T> {
		const raster = new DecodedRaster(image, version, resource);
		this.scaleRaster(raster, bounds);
		return raster;
	}

	private scaleRaster(raster: DecodedRaster, bounds?: PdfRect): void {
		raster.scale(this.width * (bounds?.width ?? 1), this.height * (bounds?.height ?? 1));
	}

	/** A decoded detail overlays the base raster, or the thumbnail while a landing page loads. */
	public async renderDetail(bytes: PdfRegionRaster, detail: PdfRasterDetail, signal: AbortSignal, landingVersion?: number): Promise<void> {
		const page = this.snapshot;
		const preview = !page && landingVersion !== undefined ? this.preview : undefined;
		const { key, bounds } = detail;
		let next: DecodedDetail | undefined;
		const { image, resource } = await this.createRegionRaster(bytes, detail.region, signal);
		try {
			signal.throwIfAborted();
			if (this.isDisposed || this.annotationRequest || this.snapshot !== page || !this.domNode.isConnected) { return; }
			if (!this.raster.value && (!preview || this.preview !== preview)) { return; }
			image.classList.add('ash-sessions-pdf-page-detail');
			image.style.left = `${bounds.x * 100}%`;
			image.style.top = `${bounds.y * 100}%`;
			const decoded = this.prepareRaster(image, resource, page?.annotationVersion ?? landingVersion, bounds);
			next = Object.assign(decoded, { detail });
			if (this.stagingZoom) {
				if (this.detailTargets.has(key)) { this.stagedDetails.set(key, next); }
				return;
			}
			this.mountDetail(next);
			if (preview || (landingVersion !== undefined && bounds.width === 1 && bounds.height === 1)) {
				this.keepLandingDetail(detail, landingVersion);
			}
			if (this.detailTargetsCoverViewport && this.detailTargets.has(key) && [...this.detailTargets].every(target => this.details.has(target))) {
				for (const existing of this.details.keys()) {
					if (!this.detailTargets.has(existing)) { this.retireDetail(existing, detail.dimension); }
				}
			}
		} finally {
			if (!next) { resource.dispose(); }
			else if (this.details.get(key) !== next && this.stagedDetails.get(key) !== next) { next.dispose(); }
		}
	}

	private keepLandingDetail(detail: PdfRasterDetail, version: number | undefined): void {
		const previous = this.zoomRaster;
		const { bounds } = detail;
		if (previous && previous.dimension === detail.dimension && previous.details.length === 1
			&& previous.details[0].key !== detail.key && this.details.get(previous.details[0].key)?.originalVersion === version
			&& previous.bounds.x === bounds.x && previous.bounds.width === bounds.width
			&& pdfRasterIntersects(previous.bounds, bounds)) {
			const y = Math.min(previous.bounds.y, bounds.y);
			const bottom = Math.max(previous.bounds.y + previous.bounds.height, bounds.y + bounds.height);
			this.zoomRaster = { dimension: detail.dimension, bounds: { ...bounds, y, height: bottom - y }, details: [...previous.details, detail] };
			return;
		}
		this.zoomRaster = { dimension: detail.dimension, bounds, details: [detail] };
		for (const old of previous?.details ?? []) {
			if (old.key !== detail.key) { this.details.deleteAndDispose(old.key); }
		}
	}

	/** Keep the decoded raster on eviction from the viewport. Detached glyphs would all reflow on remount. */
	public releaseTextLayer(): void {
		this.textLifetime.clear();
		this.textLayer = undefined;
		this.textSelection = undefined;
	}

	/** Offscreen prefetch can decode the raster before allocating selectable glyphs. */
	public ensureTextLayer(): void {
		const page = this.snapshot;
		if (!page?.characters.length || this.textLifetime.value) { return; }
		const store = new DisposableStore();
		this.textLifetime.value = store;
		const document = this.domNode.ownerDocument;
		const window = getWindow(this.domNode);
		const text = h(document, 'div', { className: 'ash-sessions-pdf-text' });
		store.add(toDisposable(() => text.remove()));
		const content = h(document, 'div', { className: 'ash-sessions-pdf-text-content' });
		const highlight = h(document, 'div', { className: 'ash-sessions-pdf-selection', attributes: { 'aria-hidden': 'true' } });
		content.style.width = `${page.width}px`;
		content.style.height = `${page.height}px`;
		text.append(highlight, content);
		const pending = store.add(new MutableDisposable<IDisposable>());
		const renderer = new PdfTextLayerRenderer(document, page);
		const build = (): void => {
			// A visible page needs caret targets even when Chromium grants no idle time.
			// Bound each frame's work and let the viewport cancel the next slice on a fling.
			const stop = window.performance.now() + 2;
			let nodes = 0;
			do {
				renderer.appendNext(content);
				nodes++;
			} while (renderer.positions.length < page.characters.length && nodes < 256 && window.performance.now() < stop);
			if (renderer.positions.length < page.characters.length) {
				pending.value = scheduleAtNextAnimationFrame(window, build);
				return;
			}
			pending.clear();
			// Publish once: partially built glyphs cannot be selected and would trigger layout on every batch.
			content.style.transform = `scale(${this.width / page.width})`;
			this.textLayer = content;
			this.rasterLayer.after(text);
			this.textSelection = store.add(new PdfTextSelection(page, () => this.raster.value?.image, content, highlight, renderer.positions));
			this.changed.fire();
		};
		pending.value = scheduleAtNextAnimationFrame(window, build);
	}
}

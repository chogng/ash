import { addDisposableListener, getWindow, h, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { PdfPage, PdfRect } from '../../../../platform/pdf/common/pdfService.js';
import { getPdfRasterDetails, getPdfZoomRaster, pdfZoomOutRasterScale, pdfRasterEncloses, pdfRasterIntersects, projectPdfZoomBounds, type PdfRasterDetail, type PdfZoomProjection, type PdfZoomRaster } from './pdfRasterDetail.js';
import { PdfTextLayerRenderer } from './pdfTextLayer.js';
import { PdfTextSelection } from './pdfTextSelection.js';

export interface PdfThumbnail extends Pick<PdfPage, 'widthPoints' | 'heightPoints'> {
	readonly image: HTMLImageElement;
}

export interface PdfPagePreview extends Pick<PdfPage, 'widthPoints' | 'heightPoints'> {
	readonly canvas: HTMLCanvasElement;
}

type DecodedRaster = IDisposable & {
	readonly image: HTMLImageElement;
	readonly width: number;
	readonly height: number;
};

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

/** Owns one page's raster and selectable text in both reading modes. */
export class PdfPageView extends Disposable {
	/** Hosts may place, size and listen to this stable root; its content belongs to the page. */
	public readonly domNode: HTMLElement;
	private readonly rasterLayer: HTMLElement;
	private readonly raster = this._register(new MutableDisposable<DecodedRaster>());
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
	public get hasText(): boolean { return this.textSelection !== undefined; }
	public selectionBounds(range: Range): PdfRect | undefined { return this.textSelection?.getBounds(range); }

	constructor(document: Document, handlers: {
		pointerDown(event: PointerEvent): void;
		pointerMove(event: PointerEvent): void;
		pointerUp(event: PointerEvent): void;
		pointerCancel(): void;
	}) {
		super();
		this.domNode = h(document, 'div', { className: 'ash-sessions-pdf-stage' });
		this.rasterLayer = h(document, 'div', { className: 'ash-sessions-pdf-rasters', attributes: { 'aria-hidden': 'true' } });
		this.domNode.append(this.rasterLayer);
		this._register(addDisposableListener(this.domNode, 'pointerdown', handlers.pointerDown));
		this._register(addDisposableListener(this.domNode, 'pointermove', handlers.pointerMove));
		this._register(addDisposableListener(this.domNode, 'pointerup', handlers.pointerUp));
		this._register(addDisposableListener(this.domNode, 'pointercancel', handlers.pointerCancel));
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public setSize(width: number, height: number): void {
		if (width === this.width && height === this.height) { return; }
		this.width = width;
		this.height = height;
		this.domNode.style.width = `${width}px`;
		this.domNode.style.height = `${height}px`;
		if (this.raster.value) { this.scaleRaster(this.raster.value); }
		for (const [, raster] of this.details) { this.scaleRaster(raster, raster.detail.bounds); }
		if (this.textLayer && this.snapshot) { this.textLayer.style.transform = `scale(${width / this.snapshot.width})`; }
	}

	public setWheelPreview(active: boolean): void {
		if (this.wheelPreview === active) { return; }
		this.wheelPreview = active;
		if (!active) {
			for (const [, { image }] of this.zoomCache) { image.remove(); }
		}
	}

	/** Copy the decoded pixels while the sidebar owns the image. Its virtual row can disappear at any time. */
	public showThumbnail(thumbnail: PdfThumbnail): void {
		const preview = this.copyPreview(thumbnail);
		if (preview) { this.showPreview(preview); }
	}

	public async renderPreview(thumbnail: Pick<PdfPage, 'widthPoints' | 'heightPoints'> & { bytes: Uint8Array; }, signal: AbortSignal): Promise<void> {
		const { image, resource } = this.createRaster(thumbnail.bytes);
		try {
			await raceCancellationError(image.decode(), signal);
			signal.throwIfAborted();
			if (!this.snapshot && !this.isDisposed) { this.showThumbnail({ ...thumbnail, image }); }
		} finally { resource.dispose(); }
	}

	/** Transfers a detached preview to the cache before the full page and its blob URL are released. */
	public capturePreview(): PdfPagePreview | undefined {
		if (this.preview) {
			const preview = this.preview;
			this.clearThumbnail();
			return preview;
		}
		const image = this.raster.value?.image;
		const page = this.snapshot;
		return image && page ? this.copyPreview({ image, widthPoints: page.widthPoints, heightPoints: page.heightPoints }) : undefined;
	}

	private copyPreview(thumbnail: PdfThumbnail): PdfPagePreview | undefined {
		const { image } = thumbnail;
		if (!image.naturalWidth || !image.naturalHeight) { return; }
		const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
		const canvas = h(this.domNode.ownerDocument, 'canvas', {
			className: 'ash-sessions-pdf-page-thumbnail',
			properties: { width: Math.max(1, Math.round(image.naturalWidth * scale)), height: Math.max(1, Math.round(image.naturalHeight * scale)) },
			attributes: { 'aria-hidden': 'true' },
		});
		const context = canvas.getContext('2d');
		if (!context) { return; }
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		return { canvas, widthPoints: thumbnail.widthPoints, heightPoints: thumbnail.heightPoints };
	}

	public showPreview(preview: PdfPagePreview): void {
		this.clearThumbnail();
		this.preview = preview;
		this.domNode.classList.add('showing-thumbnail');
		this.domNode.append(preview.canvas);
	}

	public clearThumbnail(): void {
		if (!this.preview) { return; }
		this.preview.canvas.remove();
		this.preview = undefined;
		this.domNode.classList.remove('showing-thumbnail');
	}

	public clear(): void {
		this.generation++;
		this.clearThumbnail();
		this.clearDetails();
		this.decoding.clear(); this.releaseTextLayer(); this.raster.clear();
		this.snapshot = undefined;
		this.domNode.replaceChildren(this.rasterLayer);
	}

	public async render(page: PdfPage, bytes: Uint8Array, dimension: number, signal?: AbortSignal, deferText = false): Promise<void> {
		const generation = ++this.generation;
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
		this.clearThumbnail();
		const next = this.prepareRaster(image, raster);
		const previous = this.raster.value?.image;
		if (previous && this.snapshot?.page === page.page && this.snapshot.revision === page.revision && dimension > this.dimension) {
			// Sharpening a page preserves its text selection and annotation controls.
			previous.replaceWith(image);
			this.raster.value = next;
			this.dimension = dimension;
			return;
		}
		this.releaseTextLayer();
		this.clearDetails();
		this.snapshot = page;
		this.dimension = dimension;
		this.domNode.dataset.pageNumber = String(page.page);
		this.rasterLayer.replaceChildren(image);
		this.domNode.replaceChildren(this.rasterLayer);
		this.raster.value = next;
		if (!deferText) { this.ensureTextLayer(); }
	}

	public clearDetails(): void {
		this.zoomRaster = undefined;
		this.stagingZoom = false;
		this.stagedDetails.clearAndDisposeAll();
		this.detailTargets.clear();
		this.fittedDetailKeys.clear();
		this.details.clearAndDisposeAll();
		this.zoomCache.clearAndDisposeAll();
		this.cachedPixels = 0;
	}

	public retainZoomDetails(page: PdfPage, visible: PdfRect, dimension: number, maximumDimension: number, zoom: { readonly active: boolean; readonly prediction?: PdfZoomProjection; readonly warmFit?: boolean; readonly batch: boolean; }): PdfRasterDetail[] {
		const prediction = zoom.prediction;
		const zoomingOut = prediction?.direction === 'out';
		const current = this.zoomRaster;
		// Start the next raster while the previous one still has enough pixels to paint.
		let required = dimension;
		if (zoomingOut) { required = dimension * (pdfZoomOutRasterScale - 0.02); }
		else if (zoom.active && !zoom.batch) { required = Math.min(maximumDimension, dimension * 1.04); }
		let target = visible;
		if (current && zoomingOut) {
			const scale = current.dimension > dimension ? pdfZoomOutRasterScale : current.dimension / dimension;
			target = projectPdfZoomBounds(prediction, scale);
		}
		// Finish a covering batch even if the gesture has moved to a higher
		// density. Otherwise continuous input can starve the first presentation.
		if (!current || !pdfRasterEncloses(current.bounds, target) || (current.dimension < required && !(zoom.batch && this.stagingZoom))) {
			this.zoomRaster = undefined;
			if (zoom.active) {
				const next = getPdfZoomRaster(page, visible, dimension, maximumDimension, {
					prediction,
					warmFit: zoom.warmFit,
				});
				this.zoomRaster = this.findDecodedHandoff(next) ?? next;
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
		for (const [, raster] of this.zoomCache) { raster.image.remove(); }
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
		const { detail, image } = raster;
		const pixels = detail.region.width * detail.region.height;
		if ((!this.zoomRaster && detail.dimension >= nextDimension) || pixels > zoomCachePixels) {
			raster.dispose();
			return;
		}
		// Keep decoded coverage at nearby scales for both directions. A rapid
		// reversal can reuse a denser crop before the next request returns.
		// The preview changes a parent transform. Keep resident tiles in the
		// layer so a reversal can reuse their textures without mounting a burst.
		if (!this.wheelPreview) { image.remove(); }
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
		this.rasterLayer.insertBefore(next.image, sharper?.image ?? null);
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

	private prepareRaster(image: HTMLImageElement, resource: IDisposable, bounds?: PdfRect): DecodedRaster {
		// Raster boxes keep a fixed size so zoom updates can transform the
		// decoded pixels without resampling every tile on the renderer thread.
		const pixelRatio = getWindow(image).devicePixelRatio;
		const width = Math.max(1, image.naturalWidth / pixelRatio);
		const height = Math.max(1, image.naturalHeight / pixelRatio);
		image.style.width = `${width}px`;
		image.style.height = `${height}px`;
		const raster = Object.assign(resource, { image, width, height });
		this.scaleRaster(raster, bounds);
		return raster;
	}

	private scaleRaster(raster: DecodedRaster, bounds?: PdfRect): void {
		const width = this.width * (bounds?.width ?? 1);
		const height = this.height * (bounds?.height ?? 1);
		raster.image.style.transform = `scale(${width / raster.width}, ${height / raster.height})`;
	}

	/** A decoded detail overlays the base raster without replacing text or selection. */
	public async renderDetail(bytes: Uint8Array, detail: PdfRasterDetail, signal: AbortSignal): Promise<void> {
		const page = this.snapshot;
		const { key, bounds } = detail;
		const { image, resource } = this.createRaster(bytes);
		try {
			await raceCancellationError(image.decode(), signal);
			signal.throwIfAborted();
			if (this.isDisposed || this.snapshot !== page || !this.domNode.isConnected) { return; }
			if (!this.raster.value) { return; }
			image.classList.add('ash-sessions-pdf-page-detail');
			image.style.left = `${bounds.x * 100}%`;
			image.style.top = `${bounds.y * 100}%`;
			const decoded = this.prepareRaster(image, resource, bounds);
			const next = Object.assign(decoded, { detail });
			if (this.stagingZoom) {
				if (this.detailTargets.has(key)) { this.stagedDetails.set(key, next); }
				return;
			}
			this.mountDetail(next);
			if (this.detailTargetsCoverViewport && this.detailTargets.has(key) && [...this.detailTargets].every(target => this.details.has(target))) {
				for (const existing of this.details.keys()) {
					if (!this.detailTargets.has(existing)) { this.retireDetail(existing, detail.dimension); }
				}
			}
		} finally {
			if (this.details.get(key) !== resource && this.stagedDetails.get(key) !== resource) { resource.dispose(); }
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

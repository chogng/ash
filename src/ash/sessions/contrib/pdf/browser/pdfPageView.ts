import { addDisposableListener, getWindow, h, runWhenWindowIdle, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { PdfPage, PdfPoint, PdfRect } from '../../../../platform/pdf/common/pdfService.js';
import { pdfRasterContains, pdfRasterIntersects, type PdfRasterDetail } from './pdfRasterDetail.js';
import { PdfTextLayerRenderer } from './pdfTextLayer.js';
import { PdfTextSelection } from './pdfTextSelection.js';

export interface PdfThumbnail extends Pick<PdfPage, 'widthPoints' | 'heightPoints'> {
	readonly image: HTMLImageElement;
}

/** Owns one page's raster and selectable text in both reading modes. */
export class PdfPageView extends Disposable {
	/** Hosts may place, size and listen to this stable root; its content belongs to the page. */
	public readonly domNode: HTMLElement;
	private readonly raster = this._register(new MutableDisposable<IDisposable>());
	private readonly decoding = this._register(new MutableDisposable<IDisposable>());
	private readonly details = this._register(new DisposableMap<string, IDisposable & { readonly detail: PdfRasterDetail; }>());
	private readonly detailTargets = new Set<string>();
	private readonly textLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChangeText = this.changed.event;
	private textLayer: HTMLElement | undefined;
	private textSelection: PdfTextSelection | undefined;
	private snapshot: PdfPage | undefined;
	private preview: { canvas: HTMLCanvasElement; widthPoints: number; heightPoints: number; } | undefined;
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
		this._register(addDisposableListener(this.domNode, 'pointerdown', handlers.pointerDown));
		this._register(addDisposableListener(this.domNode, 'pointermove', handlers.pointerMove));
		this._register(addDisposableListener(this.domNode, 'pointerup', handlers.pointerUp));
		this._register(addDisposableListener(this.domNode, 'pointercancel', handlers.pointerCancel));
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public setSize(width: number, height: number): void {
		this.domNode.style.width = `${width}px`;
		this.domNode.style.height = `${height}px`;
		if (this.textLayer && this.snapshot) { this.textLayer.style.transform = `scale(${width / this.snapshot.width})`; }
	}

	/** Copy the decoded pixels while the sidebar owns the image. Its virtual row can disappear at any time. */
	public showThumbnail(thumbnail: PdfThumbnail): void {
		this.clearThumbnail();
		const { image } = thumbnail;
		const canvas = h(this.domNode.ownerDocument, 'canvas', {
			className: 'ash-sessions-pdf-page-thumbnail',
			properties: { width: image.naturalWidth, height: image.naturalHeight },
			attributes: { 'aria-hidden': 'true' },
		});
		const context = canvas.getContext('2d');
		if (!context) { return; }
		context.drawImage(image, 0, 0);
		this.preview = { canvas, widthPoints: thumbnail.widthPoints, heightPoints: thumbnail.heightPoints };
		this.domNode.append(canvas);
	}

	public clearThumbnail(): void {
		this.preview?.canvas.remove();
		this.preview = undefined;
	}

	public clear(): void {
		this.generation++;
		this.clearThumbnail();
		this.clearDetails();
		this.decoding.clear(); this.releaseTextLayer(); this.raster.clear();
		this.snapshot = undefined;
		this.domNode.replaceChildren();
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
		const previous = this.domNode.querySelector(':scope > img');
		if (previous && this.snapshot?.page === page.page && this.snapshot.revision === page.revision && dimension > this.dimension) {
			// Sharpening a page preserves its text selection and annotation controls.
			previous.replaceWith(image);
			this.raster.value = raster;
			this.dimension = dimension;
			return;
		}
		this.releaseTextLayer();
		this.clearDetails();
		this.snapshot = page;
		this.dimension = dimension;
		this.domNode.dataset.pageNumber = String(page.page);
		this.domNode.replaceChildren(image);
		this.raster.value = raster;
		if (!deferText) { this.ensureTextLayer(); }
	}

	public clearDetails(): void {
		this.detailTargets.clear();
		this.details.clearAndDisposeAll();
	}

	public hasSharpDetailAt(point: PdfPoint, dimension: number): boolean {
		for (const [, { detail }] of this.details) {
			if (detail.dimension >= dimension && pdfRasterContains(detail.bounds, point)) { return true; }
		}
		return false;
	}

	public retainDetails(details: readonly PdfRasterDetail[], visible: PdfRect): PdfRasterDetail[] {
		const targets = this.detailTargets;
		targets.clear();
		for (const detail of details) { targets.add(detail.key); }
		const missing = details.filter(detail => !this.details.has(detail.key));
		const dimension = details[0]?.dimension;
		// Keep one visible previous resolution while its replacement decodes.
		let fallbackDimension = 0;
		if (missing.length) {
			for (const [, { detail }] of this.details) {
				if (detail.kind === 'tile' && detail.dimension !== dimension && pdfRasterIntersects(detail.bounds, visible)) {
					fallbackDimension = Math.max(fallbackDimension, detail.dimension);
				}
			}
		}
		for (const [key, { detail }] of this.details) {
			const fallback = missing.length && (detail.dimension === fallbackDimension || detail.kind === 'focus') && pdfRasterIntersects(detail.bounds, visible);
			if (!targets.has(key) && !fallback) {
				this.details.deleteAndDispose(key);
			}
		}
		return missing;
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

	/** A decoded detail overlays the base raster without replacing text or selection. */
	public async renderDetail(bytes: Uint8Array, detail: PdfRasterDetail, signal: AbortSignal): Promise<void> {
		const page = this.snapshot;
		const { key, bounds } = detail;
		const { image, resource } = this.createRaster(bytes);
		try {
			await raceCancellationError(image.decode(), signal);
			signal.throwIfAborted();
			if (this.isDisposed || this.snapshot !== page || !this.domNode.isConnected) { return; }
			const base = this.domNode.querySelector(':scope > img');
			if (!base) { return; }
			image.classList.add('ash-sessions-pdf-page-detail');
			image.style.left = `${bounds.x * 100}%`;
			image.style.top = `${bounds.y * 100}%`;
			image.style.width = `${bounds.width * 100}%`;
			image.style.height = `${bounds.height * 100}%`;
			if (detail.kind === 'focus') {
				for (const [existing, raster] of this.details) {
					if (raster.detail.kind === 'focus') { this.details.deleteAndDispose(existing); }
				}
			}
			this.details.set(key, Object.assign(resource, { detail }));
			this.domNode.insertBefore(image, this.domNode.querySelector(':scope > :not(img)'));
			if (this.detailTargets.has(key) && [...this.detailTargets].every(target => this.details.has(target))) {
				for (const existing of this.details.keys()) {
					if (!this.detailTargets.has(existing)) { this.details.deleteAndDispose(existing); }
				}
			}
		} finally {
			if (this.details.get(key) !== resource) { resource.dispose(); }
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
		content.inert = true;
		text.append(highlight, content);
		const pending = store.add(new MutableDisposable<IDisposable>());
		const renderer = new PdfTextLayerRenderer(document, page);
		const build = (idle: IdleDeadline): void => {
			const stop = window.performance.now() + (idle.didTimeout ? 4 : Math.min(4, idle.timeRemaining()));
			const batch = document.createDocumentFragment();
			let nodes = 0;
			do {
				renderer.appendNext(batch);
				nodes++;
			} while (renderer.positions.length < page.characters.length && nodes < 256 && window.performance.now() < stop);
			if (!this.textLayer) {
				content.style.transform = `scale(${parseFloat(this.domNode.style.width) / page.width})`;
				this.textLayer = content;
				this.domNode.insertBefore(text, this.domNode.querySelector(':scope > :not(img)'));
			}
			content.append(batch);
			if (renderer.positions.length < page.characters.length) { scheduleBuild(); return; }
			pending.clear();
			content.inert = false;
			this.textSelection = store.add(new PdfTextSelection(page, this.domNode, content, highlight, renderer.positions));
			this.changed.fire();
		};
		const scheduleBuild = () => { pending.value = scheduleAtNextAnimationFrame(window, () => { pending.value = runWhenWindowIdle(window, build, 100); }); };
		scheduleBuild();
	}
}

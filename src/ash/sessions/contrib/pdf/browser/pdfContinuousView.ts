import { getWindow, runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { ListView } from '../../../../base/browser/ui/list/listView.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { clamp } from '../../../../base/common/numbers.js';
import type { PdfPage, PdfPoint } from '../../../../platform/pdf/common/pdfService.js';
import { localize } from '../../../../nls.js';
import type { PdfAnnotationPatch, PdfDocumentModel } from './pdfDocumentModel.js';
import { PdfPageView, type PdfPagePreview, type PdfThumbnail } from './pdfPageView.js';
import '../../../../base/browser/ui/list/list.css';

interface PageEntry {
	readonly number: number;
	readonly view: PdfPageView;
	readonly controller: AbortController;
	ready?: Promise<PdfPageView>;
	previewFailed?: boolean;
	mounted: boolean;
}

interface ContinuousOptions {
	createPage(): PdfPageView;
	loadPage(number: number, signal: AbortSignal): Promise<{ page: PdfPage; bytes: Uint8Array; }>;
	loadThumbnail: PdfDocumentModel['renderThumbnail'];
	isActive(view: PdfPageView): boolean;
	canPrefetchPage(): boolean;
	/** Signed vertical scroll speed in CSS pixels per millisecond. */
	verticalVelocity(): number;
	scrollActivity(): 'idle' | 'scrolling' | 'fast';
	onDidChangePage(view: PdfPageView): void;
	onDidLoadPage(): void;
	onError(error: unknown): void;
}

type PageSize = { readonly width: number; readonly height: number; };
type PdfZoom = 'page' | 'width' | number;
type ScrollPosition = { readonly left: number; readonly top: number; };
type PreviewPage = PageSize & { readonly index: number; readonly top: number; readonly view: PdfPageView; };
type WheelPreviewBase = {
	readonly zoom: number;
	readonly overflow: string;
	readonly viewport: DOMRect;
	readonly position: ScrollPosition;
	readonly pages: readonly PreviewPage[];
	readonly documentHeight: number;
	readonly maximumPageWidth: number;
};
type WheelPreview = {
	readonly base: WheelPreviewBase;
	readonly zoom: number;
	readonly point: PdfPoint;
	readonly position: ScrollPosition;
	readonly documentWidth: number;
	readonly first: number;
	readonly last: number;
	readonly current: number;
};
const maxRetainedPages = 6;
const overscanRows = 2;

/** PDF geometry and raster loading over the shared virtual list and its scroll owner. */
export class PdfContinuousView extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly list: ListView<number>;
	private readonly entries = new Map<number, PageEntry>();
	// Sixteen 320px previews use at most 6.25 MiB of RGBA pixels. They retain no text or full-size raster.
	private readonly previews = new LRUCache<number, PdfPagePreview>(16);
	private readonly rows = new WeakMap<HTMLElement, PageEntry>();
	private readonly dimensions = new Map<number, PageSize>();
	private readonly defaultGeometry: PageSize;
	private defaultSize: PageSize;
	private readonly numbers: readonly number[];
	private readonly notify: AnimationFrameScheduler;
	private loading: { readonly entry: PageEntry; readonly controller: AbortController; } | undefined;
	private previewRequest: AbortController | undefined;
	private decodingPreview: PageEntry | undefined;
	private zoom: PdfZoom = 'page';
	private width = 0;
	private height = 0;
	private documentWidth = 0;
	private notifiedPage = 0;
	private notifiedTop = -1;
	private viewportTop = 0;
	private zoomScroll: { readonly left: number; readonly top: number; readonly exactLeft: number; readonly exactTop: number; } | undefined;
	private wheelPreview: WheelPreview | undefined;
	private readonly wheelCommit = this._register(new MutableDisposable());
	private scrollingDown = true;
	private lastPageLoadMs = 0;
	private lastPreviewLoadMs = 0;
	private prefetchDeferred = false;
	private hiddenScrollTop: number | undefined;
	private revealing: { readonly number: number; readonly restoreTop: number; } | undefined;
	private revealedPage: { readonly number: number; readonly top: number; } | undefined;
	private readonly inset: number;
	public get viewport(): HTMLElement { return this.list.scrollElement; }

	constructor(private readonly container: HTMLElement, first: PdfPage, private readonly options: ContinuousOptions) {
		super();
		this.inset = parseFloat(getWindow(container).getComputedStyle(container).getPropertyValue('--ash-spacing-size120')) || 12;
		this.numbers = Array.from({ length: first.pageCount }, (_, index) => index + 1);
		this.defaultGeometry = { width: first.widthPoints * 96 / 72, height: first.heightPoints * 96 / 72 };
		this.defaultSize = this.defaultGeometry;
		this.list = this._register(new ListView(container, {
			scrolling: 'managed', horizontalScrolling: true, handleMouseWheel: false,
			// Keep nearby rasters and selectable text mounted through short scroll reversals.
			overscanRows,
			ariaLabel: localize('sessions.pdfPreview.document', 'PDF document'),
			getId: number => String(number), getHeight: number => this.size(number).height + this.inset * 2,
			role: 'rowgroup', accessibilityProvider: { getRole: () => 'presentation' },
			renderItem: (number, _index, row) => {
				row.classList.add('ash-sessions-pdf-page-row');
				const entry = this.entries.get(number) ?? this.createEntry(number);
				// Keep the map in mount order so a return scroll can reuse the most recent decoded pages.
				this.entries.delete(number);
				this.entries.set(number, entry);
				entry.mounted = true;
				this.rows.set(row, entry);
				const size = this.size(number);
				entry.view.setSize(size.width, size.height);
				return entry.view.domNode;
			},
			onDidRemoveRow: row => {
				const entry = this.rows.get(row);
				if (entry) {
					entry.mounted = false;
					entry.view.setWheelPreview(false);
					entry.view.domNode.style.removeProperty('transform');
					entry.view.domNode.style.removeProperty('visibility');
					entry.view.clearDetails();
					entry.view.releaseTextLayer();
				}
				this.rows.delete(row);
			},
		}));
		this.domNode = this.list.domNode;
		this.domNode.classList.add('ash-sessions-pdf-page', 'ash-sessions-pdf-continuous');
		this.domNode.tabIndex = 0;
		this.list.element.setAttribute('role', 'document');
		this.notify = this._register(new AnimationFrameScheduler(getWindow(container), () => this.updateViewport()));
		this._register(this.list.onDidRenderRows(() => this.notify.schedule()));
		this._register(toDisposable(() => {
			for (const entry of this.entries.values()) { entry.controller.abort(); entry.view.dispose(); }
			this.entries.clear();
			this.previews.clear();
		}));
	}

	private createEntry(number: number): PageEntry {
		const view = this.options.createPage();
		const preview = this.previews.get(number);
		if (preview) {
			this.previews.delete(number);
			view.showPreview(preview);
		}
		view.domNode.dataset.pageNumber = String(number);
		view.domNode.setAttribute('aria-label', localize('sessions.pdfPreview.page', 'Page {0} of {1}', number, this.numbers.length));
		view.domNode.setAttribute('aria-busy', 'true');
		const entry = { number, view, controller: new AbortController(), mounted: true };
		return entry;
	}

	public *mountedPages(): Iterable<PdfPageView> {
		for (const entry of this.entries.values()) {
			if (entry.mounted) { yield entry.view; }
		}
	}

	public *rasterPages(): Iterable<PdfPageView> {
		const preview = this.wheelPreview;
		if (!preview) { yield* this.mountedPages(); return; }
		for (let number = preview.first; number <= preview.last; number++) {
			const entry = this.entries.get(number);
			if (entry?.mounted) { yield entry.view; }
		}
	}

	public rasterViewport(): DOMRect {
		return this.wheelPreview?.base.viewport ?? this.viewport.getBoundingClientRect();
	}

	public rasterBounds(view: PdfPageView): DOMRect {
		const preview = this.wheelPreview;
		const page = preview?.base.pages.find(page => page.view === view);
		if (!preview || !page) { return view.domNode.getBoundingClientRect(); }
		const ratio = preview.zoom / preview.base.zoom;
		const width = page.width * ratio;
		const height = page.height * ratio;
		const left = (preview.documentWidth - width) / 2 - preview.position.left;
		const top = this.scaledRowTop(page.top, page.index, ratio) + this.inset - preview.position.top;
		// Raster planning can use the same projected geometry as the visual
		// transform without asking the browser to flush styles in this frame.
		return new DOMRect(preview.base.viewport.left + left, preview.base.viewport.top + top, width, height);
	}

	public scheduleViewportUpdate(): void {
		this.notify.schedule();
	}

	/** Reconsider an offscreen raster once the editor has serviced the visible tiles. */
	public resumePagePrefetch(): void {
		if (this.prefetchDeferred) {
			this.prefetchDeferred = false;
			this.notify.schedule();
		}
	}

	/** Schedule from the current viewport after each load. Fast scrolling can skip intermediate pages. */
	private updateViewport(): void {
		if (this.hiddenScrollTop !== undefined) {
			if (this.container.clientWidth === 0 || this.container.clientHeight === 0) return;
			const top = this.hiddenScrollTop;
			this.hiddenScrollTop = undefined;
			this.layoutViewport(this.zoom, undefined, undefined, top);
		}
		const base = this.wheelPreview?.base;
		if (base && (this.list.scrollTop !== base.position.top || this.viewport.scrollLeft !== base.position.left)) {
			this.commitWheelZoom();
		}
		const preview = this.wheelPreview;
		const top = preview?.position.top ?? this.list.scrollTop;
		if (top !== this.viewportTop) {
			this.scrollingDown = top > this.viewportTop;
			this.viewportTop = top;
		}
		const bottom = top + this.list.renderHeight;
		const first = preview?.first ?? this.list.indexAt(top) + 1;
		const last = preview?.last ?? this.list.indexAt(Math.max(top, bottom - 1)) + 1;
		if (this.revealedPage?.top !== top) { this.revealedPage = undefined; }
		const atEnd = top > 0 && bottom >= this.list.getElementTop(this.numbers.length) - 1;
		const current = this.revealing?.number ?? this.revealedPage?.number ??
			preview?.current ?? (atEnd ? last : this.list.indexAt(top + this.list.renderHeight * 0.35) + 1);
		if (!preview) { this.notifyCurrentPage(current); }
		let next: PageEntry | undefined;
		let bestDistance = Infinity;
		let bestPriority = Infinity;
		let nextIsPreview = false;
		const retained: PageEntry[] = [];
		const activity = this.options.scrollActivity();
		const fast = activity === 'fast';
		const outrunsPreviews = fast && this.outrunsPreviews();
		const previewTravel = outrunsPreviews ? this.options.verticalVelocity() * this.lastPreviewLoadMs : 0;
		// If the preview would arrive late, serve the page that will be under the reader's eye.
		const previewCenter = previewTravel ? this.list.indexAt(Math.max(0, top + this.list.renderHeight / 2 + previewTravel)) + 1 : undefined;
		for (const [number, entry] of this.entries) {
			if (!entry.mounted) {
				if (number === this.revealing?.number || this.options.isActive(entry.view)) { continue; }
				if (entry.view.page) { retained.push(entry); }
				else { this.evictEntry(entry); }
				continue;
			}
			const visible = number >= first && number <= last;
			if (visible && !preview && !fast) {
				entry.view.ensureTextLayer();
			} else if (!entry.view.hasText) {
				// Keep ready selections, but stop constructing glyphs for a page moving out of view.
				entry.view.releaseTextLayer();
			}
			if (entry.ready || entry === this.decodingPreview || (!visible && preview)) { continue; }
			const needsPreview = (activity !== 'idle' || !visible) && !entry.view.geometry && !entry.previewFailed;
			// During a fling, fill visible gaps, then prepare neighbors before sharpening
			// visible pages. Offscreen sharpening can wait for the gesture to settle.
			if (!visible && !needsPreview && activity !== 'idle') { continue; }
			if (outrunsPreviews && visible && entry.view.geometry) { continue; }
			const priority = needsPreview && number === previewCenter ? -1 : visible && !entry.view.geometry ? 0
				: visible && !fast ? 1 : needsPreview ? 2 : 3;
			const side = this.scrollingDown ? number - last : first - number;
			const distance = visible ? Math.abs(number - current) : last - first + 1 + Math.abs(side) + (side > 0 ? 0 : 2);
			if (priority < bestPriority || (priority === bestPriority && distance < bestDistance)) {
				next = entry;
				bestPriority = priority;
				bestDistance = distance;
				nextIsPreview = needsPreview;
			}
		}
		// Keep the same six-page offscreen budget across both nearby and distant reversals.
		for (let index = 0; index < retained.length - maxRetainedPages; index++) { this.evictEntry(retained[index]); }
		if (!next || this.previewRequest) { return; }
		if (!nextIsPreview && (next.number < first || next.number > last) && !this.options.canPrefetchPage()) {
			this.prefetchDeferred = true;
			return;
		}
		const loading = this.loading?.entry;
		if (loading) {
			if (loading.number === this.revealing?.number || (loading.number >= first && loading.number <= last)) { return; }
			const visible = next.number >= first && next.number <= last;
			// Once the page being sharpened is behind the viewport, leave time for
			// the next page's first pixels before it scrolls into view.
			const approachingGap = fast && (this.scrollingDown
				? (next.number === last + 1 || next.number === previewCenter) && loading.number < first
				: (next.number === first - 1 || next.number === previewCenter) && loading.number > last);
			const needsPixels = !next.view.geometry && (visible || approachingGap);
			// At rest, stop waiting for an offscreen raster that may still be encoding or transferring.
			const sharpenLandingPage = activity === 'idle' && visible && !nextIsPreview;
			if (!needsPixels && !sharpenLandingPage) { return; }
			this.cancelLoad();
		}
		if (nextIsPreview) {
			void this.loadPreview(next);
		} else {
			const entry = next;
			const ready = this.load(entry);
			void ready.catch(error => {
				if (entry.ready === ready && !entry.controller.signal.aborted) { this.options.onError(error); }
			});
		}
	}

	/** Can the viewport cross the mounted preview rows before a full raster is decoded? */
	private outrunsPreviews(): boolean {
		if (this.wheelPreview) { return false; }
		const travel = this.options.verticalVelocity() * this.lastPageLoadMs;
		const edge = this.list.scrollTop + (travel > 0 ? this.list.renderHeight - 1 : 0);
		return Math.abs(this.list.indexAt(Math.max(0, edge + travel)) - this.list.indexAt(edge)) > overscanRows;
	}

	private async loadPreview(entry: PageEntry): Promise<void> {
		const clock = this.notify.targetWindow.performance;
		const started = clock.now();
		const request = this.previewRequest = new AbortController();
		const signal = AbortSignal.any([entry.controller.signal, request.signal]);
		try {
			const thumbnail = await this.options.loadThumbnail(entry.number, signal);
			signal.throwIfAborted();
			const painted = entry.view.renderPreview(thumbnail, signal);
			// The document revision is free once all bytes are copied. Keep at most
			// one more native request in flight while Chromium decodes this preview.
			if (!this.decodingPreview && this.options.scrollActivity() === 'fast' && this.outrunsPreviews()) {
				this.decodingPreview = entry;
				this.previewRequest = undefined;
				this.updateViewport();
			}
			await painted;
			signal.throwIfAborted();
			entry.previewFailed = !entry.view.geometry;
			this.lastPreviewLoadMs = clock.now() - started;
			this.measurePage(entry.number, thumbnail);
		} catch {
			// A preview is optional. Let the full-page request handle errors and recovery.
			if (!signal.aborted) { entry.previewFailed = true; }
		} finally {
			if (this.previewRequest === request) { this.previewRequest = undefined; }
			if (this.decodingPreview === entry) { this.decodingPreview = undefined; }
			if (!this.isDisposed) {
				// During a fling, the document can prepare the next preview between display frames.
				if (!signal.aborted && this.options.scrollActivity() === 'fast' && this.outrunsPreviews()) { this.updateViewport(); }
				else { this.notify.schedule(); }
			}
		}
	}

	private evictEntry(entry: PageEntry): void {
		const preview = entry.view.capturePreview();
		if (preview) { this.previews.set(entry.number, preview); }
		this.disposeEntry(entry);
	}

	private disposeEntry(entry: PageEntry): void {
		entry.controller.abort();
		entry.view.dispose();
		this.entries.delete(entry.number);
	}

	private cancelLoad(): void {
		const request = this.loading;
		if (request) {
			this.loading = undefined;
			request.entry.ready = undefined;
			request.controller.abort();
		}
	}

	private load(entry: PageEntry): Promise<PdfPageView> {
		if (entry.ready) { return entry.ready; }
		const request = this.loading = { entry, controller: new AbortController() };
		const { number, view } = entry;
		const signal = AbortSignal.any([entry.controller.signal, request.controller.signal]);
		const clock = this.notify.targetWindow.performance;
		const started = clock.now();
		entry.ready = this.options.loadPage(number, signal).then(async ({ page, bytes }) => {
			signal.throwIfAborted();
			await view.render(page, bytes, 1600, signal, true);
			signal.throwIfAborted();
			this.lastPageLoadMs = clock.now() - started;
			this.measurePage(number, page);
			view.domNode.setAttribute('aria-busy', 'false');
			if (entry.mounted) { this.options.onDidLoadPage(); }
			return view;
		}).finally(() => {
			if (this.loading === request) { this.loading = undefined; }
			if (!this.isDisposed) { this.notify.schedule(); }
		});
		return entry.ready;
	}

	private measurePage(number: number, page: Pick<PdfPage, 'widthPoints' | 'heightPoints'>): void {
		const previous = this.dimensions.get(number) ?? this.defaultGeometry;
		const geometry = { width: page.widthPoints * 96 / 72, height: page.heightPoints * 96 / 72 };
		if (previous.width !== geometry.width || previous.height !== geometry.height) {
			this.layout(this.zoom, undefined, { number, geometry });
		}
	}

	private size(number: number): PageSize {
		const geometry = this.dimensions.get(number);
		return geometry ? this.scaledSize(geometry) : this.defaultSize;
	}

	public scaleAt(clientY?: number): number {
		if (this.wheelPreview) { return this.wheelPreview.zoom; }
		if (typeof this.zoom === 'number') { return this.zoom; }
		const y = clientY === undefined ? this.height / 2 : clientY - this.viewport.getBoundingClientRect().top;
		const number = this.list.indexAt(this.viewport.scrollTop + y) + 1;
		const geometry = this.dimensions.get(number) ?? this.defaultGeometry;
		return this.size(number).width / geometry.width;
	}

	private scaledSize(page: PageSize): PageSize {
		let scale = this.zoom;
		if (scale === 'width') { scale = Math.max(1, this.width - this.inset * 2) / page.width; }
		else if (scale === 'page') { scale = Math.min(Math.max(1, this.width - this.inset * 2) / page.width, Math.max(1, this.height - this.inset * 2) / page.height); }
		return { width: page.width * scale, height: page.height * scale };
	}

	public retainViewport(): void {
		this.commitWheelZoom();
		// A hidden DOM viewport reports zero even though the reader is still open.
		this.hiddenScrollTop ??= this.list.scrollTop;
	}

	public layout(zoom: PdfZoom, point?: PdfPoint, measured?: { number: number; geometry: PageSize; }): void {
		const previewZoom = this.wheelPreview?.zoom;
		if (measured && zoom === this.zoom && previewZoom !== undefined) { zoom = previewZoom; }
		this.commitWheelZoom();
		if (this.hiddenScrollTop !== undefined) {
			if (measured) this.dimensions.set(measured.number, measured.geometry);
			// Group visibility can change several times before the outer grid commits.
			this.notify.schedule();
			return;
		}
		this.layoutViewport(zoom, point, measured);
	}

	/** Present numeric wheel zoom with transforms while the mounted rows cover the viewport. */
	public previewWheelZoom(zoom: number, point: PdfPoint): void {
		this.wheelCommit.clear();
		// A fitted document can also use one common scale until mixed page sizes
		// are known. Mixed fit sizes are committed before starting a preview.
		let committed: number | undefined;
		if (typeof this.zoom === 'number') { committed = this.zoom; }
		else if (this.dimensions.size === 0) { committed = this.defaultSize.width / this.defaultGeometry.width; }
		if (this.hiddenScrollTop !== undefined || committed === undefined) {
			this.layout(zoom, point);
			return;
		}
		const previous = this.wheelPreview;
		const base = previous?.base ?? this.captureWheelBase(committed);
		const next = this.projectWheelPreview(base, previous, point, zoom, committed);
		if (!next) {
			this.commitWheelZoom();
			this.layoutViewport(zoom, point);
			return;
		}
		const ratio = zoom / committed;
		const documentHeight = this.scaledRowTop(base.documentHeight, this.numbers.length, ratio);
		const top = next.position.top;
		const bottom = Math.min(top + base.viewport.height, documentHeight);
		const first = base.pages[0]!;
		const last = base.pages[base.pages.length - 1]!;
		const lastBottom = this.scaledRowTop(last.top, last.index, ratio) + last.height * ratio + this.inset * 2;
		if (top < this.scaledRowTop(first.top, first.index, ratio) || bottom > lastBottom + 0.5
			|| base.documentHeight - base.position.top + 0.5 < bottom - top
			|| this.documentWidth - base.position.left + 0.5 < base.viewport.width) {
			this.clearWheelPreview();
			this.layoutViewport(zoom, point, undefined, undefined, next.position);
			return;
		}
		if (!previous) {
			// Clip visual overflow without changing the managed scroll extent.
			this.list.element.style.overflow = 'clip';
			this.list.element.classList.add('ash-sessions-pdf-zoom-preview');
			for (const { view } of base.pages) { view.setWheelPreview(true); }
		}
		for (const page of base.pages) {
			const style = page.view.domNode.style;
			if (page.index + 1 < next.first || page.index + 1 > next.last) {
				if (style.visibility !== 'hidden') { style.visibility = 'hidden'; }
				continue;
			}
			if (style.visibility) { style.removeProperty('visibility'); }
			const left = (next.documentWidth - page.width * ratio - this.documentWidth + page.width) / 2 + base.position.left - next.position.left;
			const offset = this.scaledRowTop(page.top, page.index, ratio) - page.top + base.position.top - top;
			style.transform = `translate(${left}px, ${offset}px) scale(${ratio})`;
		}
		this.wheelPreview = next;
		if (!previous || next.first !== previous.first || next.last !== previous.last || next.current !== previous.current) { this.notify.schedule(); }
	}

	private captureWheelBase(zoom: number): WheelPreviewBase {
		const pages: PreviewPage[] = [];
		for (const [number, entry] of this.entries) {
			if (!entry.mounted) { continue; }
			const index = number - 1;
			pages.push({ ...this.size(number), index, top: this.list.getElementTop(index), view: entry.view });
		}
		let maximumPageWidth = this.defaultGeometry.width;
		for (const geometry of this.dimensions.values()) { maximumPageWidth = Math.max(maximumPageWidth, geometry.width); }
		return {
			zoom,
			overflow: this.list.element.style.overflow,
			viewport: this.viewport.getBoundingClientRect(),
			position: { left: this.viewport.scrollLeft, top: this.list.scrollTop },
			pages: pages.sort((a, b) => a.index - b.index),
			documentHeight: this.list.getElementTop(this.numbers.length), maximumPageWidth,
		};
	}

	private projectWheelPreview(base: WheelPreviewBase, previous: WheelPreview | undefined, point: PdfPoint, zoom: number, committed: number): WheelPreview | undefined {
		const oldRatio = (previous?.zoom ?? committed) / committed;
		const ratio = zoom / committed;
		const x = point.x - base.viewport.left;
		const y = point.y - base.viewport.top;
		const old = previous?.position ?? {
			left: this.zoomScroll?.left === base.position.left ? this.zoomScroll.exactLeft : base.position.left,
			top: this.zoomScroll?.top === base.position.top ? this.zoomScroll.exactTop : base.position.top,
		};
		const anchor = this.previewPageAt(base.pages, old.top + y, oldRatio);
		if (!anchor) { return; }
		const oldWidth = previous?.documentWidth ?? this.documentWidth;
		const fractionX = (old.left + x - (oldWidth - anchor.width * oldRatio) / 2) / (anchor.width * oldRatio);
		const fractionY = (old.top + y - this.scaledRowTop(anchor.top, anchor.index, oldRatio) - this.inset) / (anchor.height * oldRatio);
		const documentWidth = Math.max(base.viewport.width, base.maximumPageWidth * zoom + this.inset * 2);
		const documentHeight = this.scaledRowTop(base.documentHeight, this.numbers.length, ratio);
		const left = clamp((documentWidth - anchor.width * ratio) / 2 + fractionX * anchor.width * ratio - x, 0, Math.max(0, documentWidth - base.viewport.width));
		const top = clamp(this.scaledRowTop(anchor.top, anchor.index, ratio) + this.inset + fractionY * anchor.height * ratio - y, 0, Math.max(0, documentHeight - base.viewport.height));
		const bottom = Math.min(top + base.viewport.height, documentHeight);
		const first = (this.previewPageAt(base.pages, top, ratio)?.index ?? anchor.index) + 1;
		const last = (this.previewPageAt(base.pages, Math.max(top, bottom - 1), ratio)?.index ?? anchor.index) + 1;
		const current = top > 0 && bottom >= documentHeight - 1 ? last
			: (this.previewPageAt(base.pages, top + base.viewport.height * 0.35, ratio)?.index ?? anchor.index) + 1;
		return { base, zoom, point, position: { left, top }, documentWidth, first, last, current };
	}

	private scaledRowTop(top: number, index: number, ratio: number): number {
		// Page heights scale, while the padding on either side of each row stays fixed.
		const padding = index * this.inset * 2;
		return (top - padding) * ratio + padding;
	}

	private previewPageAt(pages: readonly PreviewPage[], offset: number, ratio: number): PreviewPage | undefined {
		return pages.find(page => {
			const top = this.scaledRowTop(page.top, page.index, ratio);
			return offset >= top && offset < top + page.height * ratio + this.inset * 2;
		});
	}

	public commitWheelZoom(): void {
		this.wheelCommit.clear();
		const preview = this.wheelPreview;
		if (!preview) { return; }
		const position = {
			left: preview.position.left + this.viewport.scrollLeft - preview.base.position.left,
			top: preview.position.top + this.list.scrollTop - preview.base.position.top,
		};
		this.clearWheelPreview();
		this.layoutViewport(preview.zoom, preview.point, undefined, undefined, position);
	}

	public settleWheelZoom(): void {
		if (this.wheelPreview) {
			this.wheelCommit.value = runWhenWindowIdle(getWindow(this.domNode), () => this.commitWheelZoom(), 80);
		}
	}

	private clearWheelPreview(): void {
		const preview = this.wheelPreview;
		if (!preview) { return; }
		for (const { view } of preview.base.pages) {
			view.setWheelPreview(false);
			view.domNode.style.removeProperty('transform');
			view.domNode.style.removeProperty('visibility');
		}
		this.wheelPreview = undefined;
		this.list.element.style.overflow = preview.base.overflow;
		this.list.element.classList.remove('ash-sessions-pdf-zoom-preview');
	}

	private layoutViewport(
		zoom: PdfZoom,
		point?: { readonly x: number; readonly y: number; },
		measured?: { number: number; geometry: PageSize; },
		hiddenScrollTop?: number,
		position?: ScrollPosition,
	): void {
		const width = this.container.clientWidth;
		const height = this.container.clientHeight;
		if (width === 0 || height === 0) {
			if (measured) this.dimensions.set(measured.number, measured.geometry);
			return;
		}
		if (zoom === this.zoom && width === this.width && height === this.height && !measured && hiddenScrollTop === undefined && !position) { return; }
		const viewport = this.viewport;
		const bounds = viewport.getBoundingClientRect();
		const x = point ? point.x - bounds.left : bounds.width / 2;
		const y = point ? point.y - bounds.top : 0;
		const measuredTop = hiddenScrollTop ?? viewport.scrollTop;
		const measuredLeft = viewport.scrollLeft;
		const previous = point && this.zoomScroll;
		// Native scrolling rounds at every step. Keep the fraction until something
		// else scrolls the viewport or the zoom reaches a scroll boundary.
		const scrollTop = previous && previous.top === measuredTop ? previous.exactTop : measuredTop;
		const scrollLeft = previous && previous.left === measuredLeft ? previous.exactLeft : measuredLeft;
		this.zoomScroll = undefined;
		const index = Math.max(0, this.list.indexAt(scrollTop + y));
		const oldSize = this.size(index + 1);
		const fractionY = (scrollTop + y - this.list.getElementTop(index) - this.inset) / oldSize.height;
		const fractionX = (scrollLeft + x - (this.documentWidth - oldSize.width) / 2) / oldSize.width;
		const resize = this.height !== height;
		this.zoom = zoom;
		this.width = width;
		this.height = height;
		if (measured) { this.dimensions.set(measured.number, measured.geometry); }
		this.defaultSize = this.scaledSize(this.defaultGeometry);
		this.documentWidth = Math.max(width, this.defaultSize.width + this.inset * 2);
		for (const geometry of this.dimensions.values()) {
			this.documentWidth = Math.max(this.documentWidth, this.scaledSize(geometry).width + this.inset * 2);
		}
		this.list.element.style.width = `${this.documentWidth}px`;
		if (resize) { this.list.layout(height); }
		if (!this.list.items.length) {
			this.list.items = this.numbers;
			return;
		}
		for (const [number, entry] of this.entries) {
			if (entry.mounted) {
				const size = this.size(number);
				entry.view.setSize(size.width, size.height);
			}
		}
		const size = this.size(index + 1);
		const offset = position?.top ?? this.inset + fractionY * size.height - y;
		const exactLeft = position?.left ?? (this.documentWidth - size.width) / 2 + fractionX * size.width - x;
		const anchorIndex = position ? 0 : index;
		const scroll = this.list.updateElementHeights({ index: anchorIndex, offset, left: exactLeft });
		if (point && scroll) {
			const exactTop = this.list.getElementTop(anchorIndex) + offset;
			this.zoomScroll = {
				left: scroll.left, top: scroll.top,
				exactLeft: clamp(exactLeft, 0, scroll.maximumLeft),
				exactTop: clamp(exactTop, 0, scroll.maximumTop),
			};
		}
		if (hiddenScrollTop !== undefined && this.revealedPage?.top === hiddenScrollTop) {
			this.revealedPage = { ...this.revealedPage, top: this.list.scrollTop };
		}
	}

	public async reveal(number: number, top?: number, thumbnail?: PdfThumbnail, signal?: AbortSignal): Promise<PdfPageView> {
		signal?.throwIfAborted();
		this.commitWheelZoom();
		const target = this.revealing = { number, restoreTop: this.revealing?.restoreTop ?? this.list.scrollTop };
		try {
			if (thumbnail) { this.measurePage(number, thumbnail); }
			this.list.reveal(number - 1, 0);
			const entry = this.entries.get(number);
			if (!entry) { throw new Error('PDF page is outside the reading viewport'); }
			if (!entry.view.page && thumbnail) { entry.view.showThumbnail(thumbnail); }
			// An explicit jump needs the full page even if its preview is still decoding.
			this.previewRequest?.abort();
			if (!entry.ready && this.loading && this.loading.entry !== entry) {
				// Preserve the mounted preview while the explicit destination takes the document.
				this.cancelLoad();
			}
			const ready = this.load(entry);
			const view = await (signal ? raceCancellationError(ready, signal) : ready);
			signal?.throwIfAborted();
			if (this.revealing === target) {
				const offset = top === undefined ? 0 : this.inset + top * this.size(number).height;
				this.list.scrollTop = this.list.getElementTop(number - 1) + offset;
				// Short pages near the end cannot reach the viewport's usual current-page reference point.
				this.revealedPage = { number, top: this.list.scrollTop };
			}
			return view;
		} catch (error) {
			if (this.revealing === target && !this.isDisposed) {
				this.list.scrollTop = target.restoreTop;
				const failed = this.entries.get(number);
				if (failed && !failed.view.page) {
					this.disposeEntry(failed);
					if (failed.mounted) { this.list.rerender(number - 1); }
				}
			}
			throw error;
		} finally {
			if (this.revealing === target) { this.revealing = undefined; }
		}
	}

	public invalidatePage(number: number, patch?: PdfAnnotationPatch): void {
		this.previews.delete(number);
		const entry = this.entries.get(number);
		if (patch && entry?.ready && entry.view.page) {
			entry.ready = entry.ready.then(async view => {
				if (this.entries.get(number) !== entry) { return view; }
				const applied = await view.applySharedPatch(patch);
				if (this.entries.get(number) !== entry) { return view; }
				if (!applied) { this.invalidatePage(number); }
				else if (entry.mounted) { this.options.onDidLoadPage(); }
				return view;
			});
			return;
		}
		if (entry) {
			this.disposeEntry(entry);
			if (entry.mounted) { this.list.rerender(number - 1); }
			this.notify.schedule();
		}
	}

	public invalidateOtherPages(active: PdfPageView): void {
		this.previews.clear();
		for (const entry of [...this.entries.values()]) {
			if (entry.view === active) { continue; }
			this.disposeEntry(entry);
			this.list.rerender(entry.number - 1);
		}
		this.notify.schedule();
	}

	private notifyCurrentPage(number: number): void {
		const view = this.entries.get(number)?.view;
		if (!view?.page || (number === this.notifiedPage && this.list.scrollTop === this.notifiedTop)) { return; }
		this.notifiedPage = number;
		this.notifiedTop = this.list.scrollTop;
		this.options.onDidChangePage(view);
	}
}

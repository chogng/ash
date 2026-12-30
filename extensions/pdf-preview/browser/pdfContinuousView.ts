import { Disposable, LRUCache, MutableDisposable, clamp, raceCancellationError, toDisposable } from '../../../sdk/builtin-editor/base.js';
import { localize } from '../../../sdk/builtin-editor/nls.js';
import { type PdfPage, type PdfPoint, type PdfRasterImage, type PdfRect, type PdfRegionRaster, maxPdfLocalRasterPixels } from '../../../sdk/builtin-editor/pdf.js';
import { AnimationFrameScheduler, ListView, getWindow, runWhenWindowIdle } from '../../../sdk/builtin-editor/ui.js';
import type { PdfAnnotationPatch } from './pdfDocumentModel.js';
import { PdfPageView, type PdfPagePreview, type PdfThumbnail } from './pdfPageView.js';
import { getPdfRasterDimension, getPdfUncoveredStrip, getPdfViewportDetail, getPdfVisibleBounds, pdfRasterEncloses, type PdfRasterDetail } from './pdfRasterDetail.js';

interface PageEntry {
	readonly number: number;
	readonly view: PdfPageView;
	readonly controller: AbortController;
	ready?: Promise<PdfPageView>;
	previewFailed?: boolean;
	motionPreviewFailed?: boolean;
	pagePrefetchFailed?: boolean;
	wasVisible?: boolean;
	mounted: boolean;
}

interface ContinuousOptions {
	createPage(): PdfPageView;
	loadPage(number: number, dimension: number, signal: AbortSignal): Promise<{ page: PdfPage; bytes: Uint8Array; }>;
	loadThumbnail(number: number, signal: AbortSignal, dimension?: number): Promise<PdfRasterImage>;
	maximumRegionDimension(): number | undefined;
	loadLandingDetail(number: number, detail: PdfRasterDetail, signal: AbortSignal): Promise<{ bytes: PdfRegionRaster; version: number; } | undefined>;
	canPrefetchLandingDetail(): boolean;
	prefetchLandingDetail(number: number, detail: PdfRasterDetail, signal: AbortSignal): Promise<{ bytes: PdfRegionRaster; version: number; } | undefined>;
	canPrefetchPageImage(): boolean;
	prefetchPageImage(number: number, dimension: number, signal: AbortSignal): Promise<{ image: PdfRasterImage; version: number; } | undefined>;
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
type RevealTarget = { readonly number: number; readonly restoreTop: number; readonly top: number | PdfRect | undefined; readonly signal?: AbortSignal; };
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
// Detached rows share a 64 MiB pixel budget, including room for edit overlays.
const maxRetainedDetailPixels = 16 * 1024 * 1024;
const overscanRows = 2;
const maxMotionPreviewDimension = 1024;
const maxLocalMotionPreviewDimension = 1280;
const minPagePrefetchDimension = 768;
const maxPagePrefetchDimension = 4096;
const maxFastPagePrefetchDimension = 1440;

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
	private previewRequest: { readonly entry: PageEntry; readonly controller: AbortController; readonly speculative?: boolean; } | undefined;
	private warmRequest: { readonly entry: PageEntry; readonly controller: AbortController; readonly ahead: boolean; } | undefined;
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
	private landingPending = false;
	private lastPageLoadMs = 0;
	private lastPreviewLoadMs = 0;
	private lastMotionPreviewLoadMs = 0;
	private lastLandingLoadMs = 0;
	private lastPagePrefetch: { duration: number; pixelsPerMs: number; } | undefined;
	private prefetchDeferred = false;
	private hiddenScrollTop: number | undefined;
	private revealing: RevealTarget | undefined;
	private revealedPage: { readonly number: number; readonly top: number; } | undefined;
	private readonly inset: number;
	public get viewport(): HTMLElement { return this.list.scrollElement; }
	public get landingDetailLatency(): number { return this.lastLandingLoadMs; }

	constructor(private readonly container: HTMLElement, first: PdfPage, private readonly options: ContinuousOptions) {
		super();
		this.inset = parseFloat(getWindow(container).getComputedStyle(container).getPropertyValue('--ash-spacing-size120')) || 12;
		this.numbers = Array.from({ length: first.pageCount }, (_, index) => index + 1);
		this.defaultGeometry = { width: first.widthPoints * 96 / 72, height: first.heightPoints * 96 / 72 };
		this.defaultSize = this.defaultGeometry;
		this.list = this._register(new ListView(container, {
			horizontalScrolling: true, handleMouseWheel: false,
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
					entry.view.suspendDetails();
					this.trimRetainedDetails();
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

	private trimRetainedDetails(): void {
		let pixelsLeft = maxRetainedDetailPixels;
		for (const { mounted, view } of [...this.entries.values()].reverse()) {
			if (mounted) { continue; }
			const pixels = view.retainedDetailPixels;
			if (pixels <= pixelsLeft) { pixelsLeft -= pixels; }
			else { view.clearDetails(); }
		}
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
		let visiblePixelsMissing = false;
		const retained: PageEntry[] = [];
		const activity = this.options.scrollActivity();
		const fast = activity === 'fast';
		const warming = this.warmRequest;
		if (warming && (fast
			? (this.scrollingDown ? warming.entry.number < first : warming.entry.number > last)
			: (Math.max(first - warming.entry.number, warming.entry.number - last) > (warming.ahead ? overscanRows : 0)))) {
			this.warmRequest = undefined;
			warming.controller.abort();
		}
		if (fast) { this.landingPending = true; }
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
			entry.wasVisible ||= visible;
			visiblePixelsMissing ||= visible && !entry.view.geometry;
			if (visible && !preview && !fast) {
				entry.view.ensureTextLayer();
			} else if (!entry.view.hasText) {
				// Keep ready selections, but stop constructing glyphs for a page moving out of view.
				entry.view.releaseTextLayer();
			}
			if (entry.ready || entry === this.decodingPreview || (!visible && preview)) { continue; }
			if (fast && entry.view.preparedLanding) { continue; }
			// When the scroll settles during a thumbnail read, cover the next gap
			// before a full-page request can block the remaining visible previews.
			const needsPreview = (activity !== 'idle' || !visible || !!this.decodingPreview) && !entry.view.geometry && !entry.previewFailed;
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
		if (activity === 'idle' && (!next || next.number < first || next.number > last)) { this.landingPending = false; }
		const visible = !!next && next.number >= first && next.number <= last;
		const parallel = this.options.canPrefetchLandingDetail();
		if (fast && !preview && !this.warmRequest && (parallel || (!visiblePixelsMissing && !this.loading && !this.previewRequest))) {
			const warming = (parallel && this.tryWarmPage(first, last, top)) || this.tryWarmLanding(first, last, top, parallel);
			if (warming && !parallel) { return; }
		}
		if (activity === 'idle' && parallel && !preview && !this.revealing && !this.warmRequest && this.options.canPrefetchPageImage()) {
			if (this.options.canPrefetchPage()) { this.tryWarmPage(first, last, top, true); }
			else { this.prefetchDeferred = true; }
		}
		if (!next) { return; }
		if (this.warmRequest?.entry === next && !nextIsPreview) { return; }
		// During a fling the prefetcher chooses the next sharp crop. The page
		// queue can fill gaps here and load text once the viewport slows down.
		if (fast && parallel && !nextIsPreview && next.view.geometry) { return; }
		const landing = this.landingPending && !fast && !preview && visible && !nextIsPreview;
		if (this.previewRequest) {
			const pending = this.previewRequest.entry.number;
			const visibleGap = this.previewRequest.speculative && visible && nextIsPreview && pending !== next.number;
			if (!visibleGap && (!landing || (pending >= first && pending <= last))) { return; }
			const { controller } = this.previewRequest;
			this.previewRequest = undefined;
			controller.abort();
		}
		if (!nextIsPreview && !visible && !this.options.canPrefetchPage()) {
			this.prefetchDeferred = true;
			return;
		}
		const loading = this.loading?.entry;
		if (loading) {
			if (loading.number === this.revealing?.number || (loading.number >= first && loading.number <= last)) { return; }
			// Once the page being sharpened is behind the viewport, leave time for
			// the next page's first pixels before it scrolls into view.
			const approachingGap = fast && (this.scrollingDown
				? (next.number === last + 1 || next.number === previewCenter) && loading.number < first
				: (next.number === first - 1 || next.number === previewCenter) && loading.number > last);
			const needsPixels = !next.view.geometry && (visible || approachingGap);
			// At rest, stop waiting for an offscreen raster that may still be encoding or transferring.
			const sharpenLandingPage = landing || (activity === 'idle' && visible && !nextIsPreview);
			if (!needsPixels && !sharpenLandingPage) { return; }
			this.cancelLoad();
		}
		if (nextIsPreview) {
			const dimension = fast && !visible && !visiblePixelsMissing && !next.motionPreviewFailed
				? this.motionPreviewDimension(next.number, top, bottom) : undefined;
			void this.loadPreview(next, undefined, dimension);
		} else {
			const entry = next;
			if (landing) { this.landingPending = false; }
			const travel = fast && visible ? this.options.verticalVelocity() * clamp(this.lastPageLoadMs || 96, 64, 112) : 0;
			const detail = landing || (fast && visible) ? this.landingDetail(entry.view, travel) : undefined;
			const ready = this.load(entry, { detail });
			void ready.catch(error => {
				if (entry.ready === ready && !entry.controller.signal.aborted) { this.options.onError(error); }
			});
		}
	}

	private motionPreviewDimension(number: number, top: number, bottom: number): number | undefined {
		const velocity = this.options.verticalVelocity();
		if (!velocity) { return; }
		const distance = velocity > 0 ? this.list.getElementTop(number - 1) - bottom : top - this.list.getElementTop(number);
		// Spend spare lead time on a better raster, but keep the small placeholder
		// for a cold jump or a page the viewport is about to overtake.
		const local = this.options.canPrefetchPageImage();
		const latency = this.lastMotionPreviewLoadMs || this.lastPreviewLoadMs * 2;
		const budget = Math.max(32, local ? Math.min(105, latency) : latency) + 12;
		if (distance / Math.abs(velocity) < budget) { return; }
		const { width, height } = this.size(number);
		const dimension = Math.min(local ? maxLocalMotionPreviewDimension : maxMotionPreviewDimension, Math.ceil(Math.max(width, height)));
		return dimension >= 512 ? dimension : undefined;
	}

	private tryWarmPage(first: number, last: number, top: number, idle = false): boolean {
		if (!this.options.canPrefetchPageImage()) { return false; }
		const velocity = this.options.verticalVelocity();
		const direction = idle ? (this.scrollingDown ? 1 : -1) : Math.sign(velocity);
		if (!direction) { return false; }
		const leading = direction > 0 ? last : first;
		const center = top + this.list.renderHeight / 2;
		const horizon = clamp(this.lastPagePrefetch?.duration ?? 145, 80, 220);
		const pixelsPerMs = this.lastPagePrefetch?.pixelsPerMs ?? (1024 * 1024 / horizon);
		const projected = idle ? leading + direction : this.list.indexAt(Math.max(0, center + velocity * horizon)) + 1;
		const furthest = leading + direction * overscanRows;
		const start = (projected - furthest) * direction > 0 ? furthest : projected;
		for (let number = start; (number - furthest) * direction <= 0; number += direction) {
			const entry = this.entries.get(number);
			if (!entry?.mounted || (entry.ready && !entry.view.page) || entry.pagePrefetchFailed) { continue; }
			const { width, height } = this.size(number);
			const edge = Math.max(width, height);
			const scale = getWindow(entry.view.domNode).devicePixelRatio;
			if (idle && scale <= 1) { continue; }
			const physicalEdge = Math.ceil(edge * scale);
			const pixelBudgetEdge = Math.floor(edge * Math.sqrt(maxPdfLocalRasterPixels / (width * height)));
			const passEnd = this.list.getElementTop(direction > 0 ? number : number - 1);
			// When the sharp raster would only arrive after this page passes, use
			// the smaller grid and leave the sharp work for a page farther ahead.
			const missesPass = !idle && (passEnd - center) / velocity < horizon + 24;
			// In fit width, an unmeasured page may be taller than the list estimate.
			// Give the first raster some headroom within the native pixel budget.
			const targetEdge = this.zoom === 'width' && !entry.view.geometry ? Math.ceil(physicalEdge * 1.15) : physicalEdge;
			// Keep up with the rate at which pages enter the viewport. Budget two
			// thirds of one page of travel for the raster, leaving time for queueing
			// and paint. At rest the normal full-resolution budget takes over.
			const travelPixels = idle ? Infinity : pixelsPerMs * (height / Math.abs(velocity)) * 2 / 3;
			const travelEdge = Math.max(minPagePrefetchDimension, Math.floor(edge * Math.sqrt(travelPixels / (width * height))));
			const dimension = Math.min(targetEdge, pixelBudgetEdge, travelEdge, missesPass ? maxFastPagePrefetchDimension : maxPagePrefetchDimension);
			const existing = Math.max(entry.view.previewDimension, entry.view.wholePageDetailDimension, entry.view.page ? entry.view.dimension : 0);
			// The whole raster should cover most of the display density. At high zoom, paint only a crop.
			if (dimension < minPagePrefetchDimension || pixelBudgetEdge < physicalEdge * 0.8 || existing >= dimension - 1) { continue; }
			this.runWarmRaster(entry, true, signal => this.loadWarmPage(entry, dimension, signal), idle);
			return true;
		}
		return false;
	}

	private async loadWarmPage(entry: PageEntry, dimension: number, signal: AbortSignal): Promise<void> {
		const started = this.notify.targetWindow.performance.now();
		try {
			const result = await this.options.prefetchPageImage(entry.number, dimension, signal);
			if (!result) { entry.pagePrefetchFailed = true; return; }
			await entry.view.renderPrefetchedPage(result.image, result.version, signal);
			signal.throwIfAborted();
			const duration = Math.max(1, this.notify.targetWindow.performance.now() - started);
			this.lastPagePrefetch = { duration, pixelsPerMs: result.image.width * result.image.height / duration };
			this.measurePage(entry.number, result.image);
		} catch {
			if (!signal.aborted) { entry.pagePrefetchFailed = true; }
		}
	}

	private tryWarmLanding(first: number, last: number, top: number, parallel: boolean): boolean {
		const velocity = this.options.verticalVelocity();
		const direction = Math.sign(velocity);
		const leading = velocity > 0 ? last : first;
		const lookahead = parallel ? clamp((this.lastLandingLoadMs || 145) + 16, 72, 200) : clamp(this.lastPageLoadMs || 120, 88, 145);
		const viewportHeight = this.list.renderHeight;
		const rowHeight = this.list.getElementTop(leading) - this.list.getElementTop(leading - 1);
		const travel = velocity * lookahead;
		// If the crop takes longer than the next page's time in view, use the
		// leading edge so the worker can reach a later page already in overscan.
		const crossesNextPage = parallel && Math.abs(travel) > rowHeight + viewportHeight / 2;
		const anchor = crossesNextPage ? (direction > 0 ? viewportHeight - 1 : 0) : viewportHeight / 2;
		const projected = this.list.indexAt(Math.max(0, top + anchor + travel)) + 1;
		const ahead = (projected - leading) * direction;
		if (!direction || ahead < 0 || ahead > (crossesNextPage ? overscanRows : 1)) { return false; }
		// Protect the visible landing if the gesture stops before it reaches the
		// next page. Cancelling that speculative render would also drop PDFium's cache.
		const front = this.entries.get(leading);
		const target = !parallel && front?.view.geometry && !front.ready && !front.view.preparedLanding ? leading : projected;
		const entry = this.entries.get(target);
		if (!entry?.mounted) { return false; }
		const { view } = entry;
		const bounds = this.rasterBounds(view);
		const pixelRatio = getWindow(view.domNode).devicePixelRatio;
		const edge = Math.max(bounds.width, bounds.height);
		const geometry = view.geometry;
		const maximum = this.options.maximumRegionDimension();
		if (!geometry || view.preparedLanding || !maximum) { return false; }
		const returning = !!entry.view.page;
		if (entry.ready && (!returning || !entry.wasVisible || !parallel || ahead === 0)) { return false; }
		const following = target + direction;
		if (!parallel && following >= 1 && following <= this.numbers.length) {
			// Reserve time for the first missing preview beyond the warmed page.
			// Its render shares the same native queue as this crop.
			const firstEdge = velocity > 0 ? following - 1 : following;
			const followingReady = !!this.entries.get(following)?.view.geometry;
			const readyEdge = this.list.getElementTop(firstEdge + (followingReady ? direction : 0));
			const readyTravel = velocity > 0 ? readyEdge - top - this.list.renderHeight : top - readyEdge;
			const budget = Math.max(100, this.lastLandingLoadMs || 145) + Math.max(16, this.lastPreviewLoadMs);
			if (readyTravel / Math.abs(velocity) < budget) { return false; }
		}
		const viewport = this.rasterViewport();
		const dimension = getPdfRasterDimension(bounds, pixelRatio, view.dimension, maximum);
		if (dimension <= Math.max(view.dimension, view.previewDimension) || (returning && view.hasDetailAtDensity(dimension))) { return false; }
		// Warm one leading strip without scheduling a whole-page load behind it.
		const height = Math.min(viewport.height * 1.4, 2044 * edge / dimension);
		let cropTop = velocity > 0 ? bounds.top : bounds.bottom - height;
		if (returning) {
			cropTop = clamp(viewport.top + travel + (viewport.height - height) / 2, bounds.top, Math.max(bounds.top, bounds.bottom - height));
		}
		const visible = getPdfVisibleBounds(bounds, new DOMRect(viewport.left, cropTop, viewport.width, height));
		const detail = visible && getPdfViewportDetail(geometry, visible, dimension);
		if (!detail) { return false; }
		this.runWarmRaster(entry, parallel, signal => this.loadLandingDetail(entry, detail, signal, parallel));
		return true;
	}

	private runWarmRaster(entry: PageEntry, parallel: boolean, render: (signal: AbortSignal) => Promise<unknown>, ahead = false): void {
		const request = { entry, speculative: true, ahead, controller: new AbortController() };
		if (parallel) { this.warmRequest = request; }
		else { this.previewRequest = request; }
		const signal = AbortSignal.any([entry.controller.signal, request.controller.signal]);
		void render(signal).catch(() => undefined).finally(() => {
			if (this.warmRequest === request) { this.warmRequest = undefined; }
			if (this.previewRequest === request) { this.previewRequest = undefined; }
			if (!this.isDisposed) { this.notify.schedule(); }
		});
	}

	/** Can the viewport cross the mounted preview rows before a full raster is decoded? */
	private outrunsPreviews(): boolean {
		if (this.wheelPreview) { return false; }
		const travel = this.options.verticalVelocity() * this.lastPageLoadMs;
		const edge = this.list.scrollTop + (travel > 0 ? this.list.renderHeight - 1 : 0);
		return Math.abs(this.list.indexAt(Math.max(0, edge + travel)) - this.list.indexAt(edge)) > overscanRows;
	}

	private async loadPreview(entry: PageEntry, foreground?: AbortSignal, dimension?: number): Promise<void> {
		const clock = this.notify.targetWindow.performance;
		const started = clock.now();
		const request = this.previewRequest = { entry, speculative: dimension !== undefined, controller: new AbortController() };
		const signal = AbortSignal.any([foreground ?? entry.controller.signal, request.controller.signal]);
		try {
			const thumbnail = await this.options.loadThumbnail(entry.number, signal, dimension);
			signal.throwIfAborted();
			const painted = entry.view.renderPreview(thumbnail, signal);
			// A visible gap keeps its place in the pipeline even if the scroll
			// settled while reading. Allow at most one further native request.
			if (!foreground && !this.decodingPreview && (entry.wasVisible || (this.options.scrollActivity() === 'fast' && this.outrunsPreviews()))) {
				this.decodingPreview = entry;
				this.previewRequest = undefined;
				this.updateViewport();
			}
			await painted;
			signal.throwIfAborted();
			entry.previewFailed = !entry.view.geometry;
			if (dimension === undefined) { this.lastPreviewLoadMs = clock.now() - started; }
			else { this.lastMotionPreviewLoadMs = clock.now() - started; }
			this.measurePage(entry.number, thumbnail);
		} catch {
			// A larger preview may fail even when the small one fits the native budget.
			if (!signal.aborted && dimension !== undefined) {
				entry.motionPreviewFailed = true;
			} else if (!signal.aborted) { entry.previewFailed = true; }
		} finally {
			if (this.previewRequest === request) { this.previewRequest = undefined; }
			if (this.decodingPreview === entry) { this.decodingPreview = undefined; }
			if (!this.isDisposed) {
				// During a fling, the document can prepare the next preview between display frames.
				if (!foreground && !signal.aborted && this.options.scrollActivity() === 'fast' && this.outrunsPreviews()) { this.updateViewport(); }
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

	private load(entry: PageEntry, { detail, reveal }: { detail?: PdfRasterDetail; reveal?: RevealTarget; } = {}): Promise<PdfPageView> {
		if (entry.ready) { return entry.ready; }
		const request = this.loading = { entry, controller: new AbortController() };
		const { number, view } = entry;
		const signals = [entry.controller.signal, request.controller.signal];
		if (reveal?.signal) { signals.push(reveal.signal); }
		const signal = AbortSignal.any(signals);
		const clock = this.notify.targetWindow.performance;
		const started = clock.now();
		entry.ready = (async () => {
			if (reveal) {
				if (!view.geometry && !entry.previewFailed) { await this.loadPreview(entry, signal); }
				signal.throwIfAborted();
				// The preview may have measured a differently sized destination.
				this.positionReveal(number, reveal.top);
				detail = this.landingDetail(view, 0);
			}
			if (detail && await this.loadLandingDetail(entry, detail, signal) && this.options.scrollActivity() !== 'fast') {
				const visible = getPdfVisibleBounds(this.rasterBounds(view), this.rasterViewport());
				// An abrupt stop can leave an edge outside the predicted crop.
				// Fill it before the whole-page load takes the document queue.
				if (visible && !pdfRasterEncloses(view.preparedLanding?.bounds ?? detail.bounds, visible)) {
					const correction = this.landingDetail(view, 0);
					if (correction) { await this.loadLandingDetail(entry, correction, signal); }
				}
			}
			signal.throwIfAborted();
			const dimension = view.dimension;
			const { page, bytes } = await this.options.loadPage(number, dimension, signal);
			signal.throwIfAborted();
			await view.render(page, bytes, dimension, signal, true);
			signal.throwIfAborted();
			this.lastPageLoadMs = clock.now() - started;
			this.measurePage(number, page);
			view.domNode.setAttribute('aria-busy', 'false');
			if (entry.mounted) { this.options.onDidLoadPage(); }
			return view;
		})().finally(() => {
			if (this.loading === request) {
				this.loading = undefined;
				if (signal.aborted) { entry.ready = undefined; }
			}
			if (!this.isDisposed) { this.notify.schedule(); }
		});
		return entry.ready;
	}

	private landingDetail(view: PdfPageView, travel: number): PdfRasterDetail | undefined {
		const geometry = view.geometry;
		const maximum = this.options.maximumRegionDimension();
		if (!geometry || view.page || !maximum) { return; }
		const bounds = this.rasterBounds(view);
		const viewport = this.rasterViewport();
		const pixelRatio = getWindow(view.domNode).devicePixelRatio;
		if (view.previewDimension >= Math.ceil(Math.max(bounds.width, bounds.height) * pixelRatio)) { return; }
		const dimension = getPdfRasterDimension(bounds, pixelRatio, view.dimension, maximum);
		// Use the spare height in one tile to tolerate a short change of pace.
		const projection = clamp(travel, -viewport.height * 0.65, viewport.height * 0.65);
		const padding = projection ? Math.max(0, Math.min(viewport.height / 6, 1024 / pixelRatio - viewport.height / 2)) : 0;
		const visible = getPdfVisibleBounds(bounds, new DOMRect(viewport.x, viewport.y + projection - padding, viewport.width, viewport.height + 2 * padding))
			?? getPdfVisibleBounds(bounds, viewport);
		if (!visible || dimension <= view.dimension) { return; }
		const prepared = view.preparedLanding;
		if (prepared && prepared.dimension >= dimension && pdfRasterEncloses(prepared.bounds, visible)) { return; }
		const missing = prepared?.dimension === dimension && prepared.details.length === 1 ? getPdfUncoveredStrip(visible, prepared.bounds) : visible;
		return getPdfViewportDetail(geometry, missing, dimension);
	}

	private async loadLandingDetail({ number, view }: PageEntry, detail: PdfRasterDetail, signal: AbortSignal, prefetch = false): Promise<boolean> {
		const firstCrop = !view.preparedLanding;
		const clock = this.notify.targetWindow.performance;
		const started = clock.now();
		try {
			const result = await (prefetch ? this.options.prefetchLandingDetail(number, detail, signal) : this.options.loadLandingDetail(number, detail, signal));
			if (!result || (view.page && (view.page.annotationVersion ?? 0) !== result.version)) { return false; }
			await view.renderDetail(result.bytes, detail, signal, result.version);
			if (firstCrop) { this.lastLandingLoadMs = clock.now() - started; }
			return true;
		} catch {
			// The regular page load can recover from an unavailable crop.
			signal.throwIfAborted();
			return false;
		}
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

	public async reveal(number: number, top?: number | PdfRect, thumbnail?: PdfThumbnail, signal?: AbortSignal): Promise<PdfPageView> {
		signal?.throwIfAborted();
		this.commitWheelZoom();
		const target = this.revealing = { number, top, signal, restoreTop: this.revealing?.restoreTop ?? this.list.scrollTop };
		const wasMounted = this.entries.get(number)?.mounted;
		try {
			if (thumbnail) { this.measurePage(number, thumbnail); }
			this.list.reveal(number - 1, 0);
			const entry = this.entries.get(number);
			if (!entry) { throw new Error('PDF page is outside the reading viewport'); }
			if (!entry.view.page && thumbnail) { entry.view.showThumbnail(thumbnail); }
			this.positionReveal(number, top);
			// An explicit jump owns the next preview and the visible crop.
			this.previewRequest?.controller.abort();
			this.warmRequest?.controller.abort();
			if (!entry.ready && this.loading) {
				// Preserve the mounted preview while the explicit destination takes the document.
				this.cancelLoad();
			}
			const ready = this.load(entry, { reveal: wasMounted ? undefined : target });
			const view = await (signal ? raceCancellationError(ready, signal) : ready);
			signal?.throwIfAborted();
			if (this.revealing === target) {
				this.positionReveal(number, top);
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

	private positionReveal(number: number, top: number | PdfRect | undefined): void {
		const size = this.size(number);
		if (typeof top === 'object') {
			this.viewport.scrollLeft = (this.documentWidth - size.width) / 2 + (top.x + top.width / 2) * size.width - this.viewport.clientWidth / 2;
			top = Math.max(0, top.y + top.height / 2 - this.list.renderHeight / (2 * size.height));
		}
		const offset = top === undefined ? 0 : this.inset + top * size.height;
		this.list.scrollTop = this.list.getElementTop(number - 1) + offset;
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

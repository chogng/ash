import './splitview.css';
import type { Color } from '../../../common/color.js';
import { ScrollbarVisibility, ScrollState, type ScrollEvent } from '../../../common/scrollable.js';
import { Emitter, Event } from '../../../common/event.js';
import { type IDisposable, Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../common/lifecycle.js';
import { clamp, isFiniteNumber } from '../../../common/numbers.js';
import { Orientation, Sash, SashState, type SashPresentation } from '../sash/sash.js';
import { addDisposableListener, h, isNode } from '../../dom.js';
import { animateElement, isReducedMotion } from '../animations/animations.js';

export { Orientation } from '../sash/sash.js';

export enum LayoutPriority {
	Normal,
	Low,
	High,
}

/** Optional border painted at each boundary between adjacent panes. */
export interface ISplitViewStyles {
	readonly separatorBorder?: Color | string;
}

interface RenderRange {
	readonly start: number;
	readonly end: number;
	/** Also mount this many leading views. The host supplies their positions. */
	readonly pinned?: number;
}

function* renderIndices({ start, end, pinned = 0 }: RenderRange, limit: number): Iterable<number> {
	for (let index = Math.min(end, limit) - 1; index >= start; index--) yield index;
	for (let index = Math.min(pinned, start, limit) - 1; index >= 0; index--) yield index;
}

/**
 * Resizing a view shifts later views without changing their sizes.
 * The host owns the measurements and creates views on demand. After a size change, the host
 * listens to {@link SplitView.onDidChangeViewSizes} and calls {@link SplitView.layout} with the
 * new extent so the split and any content sharing its measurements can render together.
 */
export interface IIndependentSplitViewLayout {
	readonly viewCount: number;
	readonly minimumSize: number;
	readonly maximumSize: number;
	readonly defaultSize: number;
	readonly readOnly?: boolean;
	getViewSize(index: number): number;
	getViewOffset(index: number): number;
	/** Update measurements synchronously for live previews. Commit changes on `onDidSashChange` or `onDidSashReset`. */
	setViewSize(index: number, size: number): void;
	/** Restore a content-dependent size. Return true when an override was removed, even if the size is unchanged. */
	resetViewSize?(index: number): boolean;
	createView(index: number): Pick<IView<unknown>, 'element' | 'layout'>;
	getSashLabel?(index: number): string;
}

export interface ISplitViewDescriptor<TLayoutContext = undefined, TView extends IView<TLayoutContext> = IView<TLayoutContext>> {
	readonly size: number;
	readonly views: readonly { readonly view: TView; readonly size: number; readonly visible?: boolean; }[];
}

export interface ISplitViewOptions<TLayoutContext = undefined, TView extends IView<TLayoutContext> = IView<TLayoutContext>> {
	readonly descriptor?: ISplitViewDescriptor<TLayoutContext, TView>;
	readonly getSashOrthogonalSize?: () => number;
	/** Use an external layout with an independent trailing handle for every view, including the last. */
	readonly independentLayout?: IIndependentSplitViewLayout;
	/** Opt into windowed rendering. Called after offsets are ready, or on refreshRenderRange for scrolling.
	 * Return a half-open range of logical view indexes, including any overscan. */
	readonly getRenderRange?: (layoutChanged: boolean) => RenderRange;
	readonly orientation?: Orientation;
	/** Scales existing visible panes with the primary axis before applying constraints. Defaults to true. */
	readonly proportionalLayout?: boolean;
	readonly inverseAltBehavior?: boolean;
	/** Opt into native overflow on the split axis. Grid hosts normally clip their content. */
	readonly scrollbarVisibility?: ScrollbarVisibility;
	/** Projects stored split weights onto the viewport without saving constrained sizes. */
	readonly preserveSplitWeights?: boolean;
	/** Process the latest pointer sample per frame when the host supports animation frames. */
	readonly coalescePointerMoves?: boolean;
	/** Optional Sash presentation shared by separators created for this view. */
	readonly sashPresentation?: SashPresentation;
	readonly styles?: ISplitViewStyles;
}

/**
 * A view hosted by SplitView.
 *
 * Constraints and layout use the SplitView's primary axis. Implementations
 * receive their position on that axis and the available orthogonal size.
 */
export interface IView<TLayoutContext = undefined> {
	readonly pathIndependentLayout?: boolean;
	/** Fixed panes keep their pixel allocation when the container changes size. */
	readonly proportionalLayout?: boolean;
	/** Read once per mount. A virtual view can lazily create its content in a getter. */
	readonly element: HTMLElement;
	readonly minimumSize: number;
	readonly maximumSize: number;
	readonly priority?: LayoutPriority;
	/** Keep this view's requested pixel size across layout and visibility changes. */
	readonly preserveSize?: boolean;
	/** Whether this pane may render interaction surfaces beyond its own bounds. */
	readonly paneOverflow?: 'hidden' | 'visible';
	/** Whether dragging through the minimum size may collapse this view. */
	readonly snap?: boolean;
	readonly onDidChange: Event<number | undefined>;
	layout(size: number, offset: number, context: TLayoutContext | undefined): void;
	setVisible?(visible: boolean): void;
}

/** Controls the initial placement of a newly added SplitView view. */
export type DistributeSizing = { type: 'distribute'; };
export type SplitSizing = { type: 'split'; index: number; };
export type AutoSizing = { type: 'auto'; index: number; };
export type InvisibleSizing = { type: 'invisible'; cachedVisibleSize: number; };
export type Sizing = DistributeSizing | SplitSizing | AutoSizing | InvisibleSizing;

export const Sizing = {
	Distribute: { type: 'distribute' } as DistributeSizing,
	Split: (index: number): SplitSizing => ({ type: 'split', index }),
	Auto: (index: number): AutoSizing => ({ type: 'auto', index }),
	Invisible: (cachedVisibleSize: number): InvisibleSizing => ({ type: 'invisible', cachedVisibleSize }),
};

interface Pane {
	readonly view: Pick<IView<unknown>, 'element' | 'layout' | 'paneOverflow'>;
	container?: HTMLDivElement;
	index: number;
	visible: boolean;
}

interface ViewItem<T extends IView<unknown> = IView<unknown>> extends Pane {
	readonly view: T;
	size: number;
	offset: number;
	weight: number;
	preferredSize: number | undefined;
	cachedVisibleSize: number | undefined;
	changeListener: IDisposable | undefined;
}

class SashItem extends DisposableStore {
	active = false;

	constructor(readonly sash: Sash) {
		super();
		this.add(sash);
	}
}

interface SashDragState {
	readonly initialItems: readonly SplitViewResizeItem[];
	snapshot: readonly SplitViewResizeItem[];
	baseline: number;
	altKey: boolean | undefined;
	resized: boolean;
}

interface SplitViewResizeItem {
	readonly size: number;
	readonly cachedVisibleSize: number | undefined;
	readonly minimumSize: number;
	readonly maximumSize: number;
	readonly visible: boolean;
	readonly snap: boolean;
}

interface SplitViewResizeOptions {
	readonly boundaryIndex: number;
	readonly delta: number;
	readonly input: 'pointer' | 'keyboard';
	readonly altKey: boolean;
	readonly startSnappingEnabled: boolean;
	readonly endSnappingEnabled: boolean;
}

/** A constrained, explicit-pixel layout with accessible resize sashes. */
export class SplitView<TLayoutContext = undefined, TView extends IView<TLayoutContext> = IView<TLayoutContext>> extends Disposable {
	readonly el: HTMLDivElement;
	private readonly items: ViewItem<TView>[] = [];
	private readonly views = new Set<TView>();
	private readonly sashesByIndex = this._register(new DisposableMap<number, SashItem>());
	private readonly mounted = new Map<number, Pane>();
	private renderRange?: RenderRange;
	private sashStates: (SashState | undefined)[] = [];
	private readonly geometryAnimations: Animation[] = [];
	private readonly _onDidChangeViewSizes = this._register(new Emitter<void>());
	private readonly _onDidSashChange = this._register(new Emitter<number>());
	private readonly _onDidSashChangePreferredSize = this._register(new Emitter<number>());
	private readonly _onDidSashReset = this._register(new Emitter<number>());
	private size = 0;
	private context?: TLayoutContext;
	private get orthogonalSize(): number {
		return this.options.getSashOrthogonalSize?.() ?? (typeof this.context === 'number' ? this.context :
			this.orientation === Orientation.HORIZONTAL ? this.el.clientHeight : this.el.clientWidth);
	}
	private didLayout = false;
	private distributeOnLayout = true;
	/** Retain unconstrained proportions until the user resizes or the set of panes changes. */
	private proportionalSizes?: Map<ViewItem<TView>, number>;
	private readonly scroll = this._register(new Emitter<ScrollEvent>());
	readonly onDidScroll = this.scroll.event;
	private _startSnappingEnabled = true;
	private _endSnappingEnabled = true;
	private _orthogonalStartSash: Sash | undefined;
	private _orthogonalEndSash: Sash | undefined;
	private _sashPresentation: SashPresentation;
	readonly orientation: Orientation;

	/** Completed geometry changes from code, visibility, or live sash movement; not a user preference signal. */
	readonly onDidChangeViewSizes: Event<void> =
		this._onDidChangeViewSizes.event;
	/** User pointer or keyboard resizing has completed; reports the boundary index. */
	readonly onDidSashChange: Event<number> = this._onDidSashChange.event;
	/** Reports each retained view size changed by a completed sash resize. */
	readonly onDidSashChangePreferredSize: Event<number> = this._onDidSashChangePreferredSize.event;
	readonly onDidSashReset: Event<number> = this._onDidSashReset.event;

	constructor(
		container: HTMLElement,
		private readonly options: ISplitViewOptions<TLayoutContext, TView> = {},
	) {
		super();
		const orientation = options.orientation ?? Orientation.VERTICAL;
		this.orientation = orientation;
		this._register(toDisposable(() => this.cancelGeometryAnimations()));
		this._sashPresentation = options.sashPresentation;
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		this.el = element;
		this._register(toDisposable(() => element.remove()));
		element.className = `ash-split-view ash-split-view-${orientation === Orientation.HORIZONTAL ? 'horizontal' : 'vertical'}`;
		this.style(options.styles ?? {});
		container.append(element);
		if (options.scrollbarVisibility) {
			const overflow = options.scrollbarVisibility === ScrollbarVisibility.Visible ? 'scroll' : options.scrollbarVisibility === ScrollbarVisibility.Auto ? 'auto' : 'hidden';
			if (orientation === Orientation.HORIZONTAL) element.style.overflowX = overflow;
			else element.style.overflowY = overflow;
		}
		let scrollState: ScrollState | undefined;
		this._register(addDisposableListener(element, 'scroll', () => {
			const current = new ScrollState(false,
				element.clientWidth, element.scrollWidth, element.scrollLeft,
				element.clientHeight, element.scrollHeight, element.scrollTop);
			const previous = scrollState ?? current.withScrollPosition({ scrollLeft: 0, scrollTop: 0 });
			scrollState = current;
			this.scroll.fire(current.createScrollEvent(previous, false));
		}));
		if (options.getRenderRange || options.independentLayout) {
			this._register(addDisposableListener(element, 'focusout', event => {
				if (this.renderRange) this.releaseOutsideRange(this.renderRange, isNode(event.relatedTarget) ? event.relatedTarget : null);
			}));
		}
		this._register(toDisposable(() => {
			this.mounted.clear();
			this.views.clear();
			for (const item of this.items) item.changeListener?.dispose();
			this.items.length = 0;
		}));
		if (options.descriptor) {
			this.size = options.descriptor.size;
			this.addViews(options.descriptor.views.map(({ view, size, visible }) => ({
				view, sizing: visible === false ? Sizing.Invisible(size) : size,
			})));
		}
	}

	style(styles: ISplitViewStyles): void {
		const border = styles.separatorBorder?.toString();
		this.el.classList.toggle('ash-split-view-separator-border', !!border);
		this.el.style.setProperty('--ash-split-view-separator-border', border ?? '');
		const panes = this.options.getRenderRange ? this.mounted.values() : this.items;
		for (const item of panes) {
			item.container?.classList.toggle('ash-split-view-pane-with-separator',
				!!border && this.getViewOffset(item.index) > 0 && this.getViewSize(item.index) > 0);
		}
	}

	get sashPresentation(): SashPresentation {
		return this._sashPresentation;
	}

	set sashPresentation(presentation: SashPresentation) {
		this._sashPresentation = presentation;
		for (const [, item] of this.sashesByIndex) item.sash.presentation = presentation;
	}

	get length(): number {
		return this.options.independentLayout?.viewCount ?? this.items.length;
	}

	get startSnappingEnabled(): boolean {
		return this._startSnappingEnabled;
	}

	set startSnappingEnabled(enabled: boolean) {
		if (this._startSnappingEnabled === enabled) return;
		this._startSnappingEnabled = enabled;
		this.updateGeometry();
		this.positionSashes();
	}

	get endSnappingEnabled(): boolean {
		return this._endSnappingEnabled;
	}

	set endSnappingEnabled(enabled: boolean) {
		if (this._endSnappingEnabled === enabled) return;
		this._endSnappingEnabled = enabled;
		this.updateGeometry();
		this.positionSashes();
	}

	get orthogonalStartSash(): Sash | undefined {
		return this._orthogonalStartSash;
	}

	set orthogonalStartSash(sash: Sash | undefined) {
		this._orthogonalStartSash = sash;
		for (const [, item] of this.sashesByIndex) item.sash.orthogonalStartSash = sash;
	}

	get orthogonalEndSash(): Sash | undefined {
		return this._orthogonalEndSash;
	}

	set orthogonalEndSash(sash: Sash | undefined) {
		this._orthogonalEndSash = sash;
		for (const [, item] of this.sashesByIndex) item.sash.orthogonalEndSash = sash;
	}

	get sashItems(): { sash: Sash; disposable: IDisposable; }[] {
		const items: { sash: Sash; disposable: IDisposable; }[] = [];
		for (const [index, item] of this.sashesByIndex) items[index] = { sash: item.sash, disposable: item };
		return items;
	}

	get sashes(): readonly Sash[] {
		const result: Sash[] = [];
		for (const [index, item] of this.sashesByIndex) result[index] = item.sash;
		return result;
	}

	get minimumSize(): number {
		const layout = this.options.independentLayout;
		if (layout) return layout.viewCount * layout.minimumSize;
		return this.visibleItems().reduce(
			(total, item) => total + item.view.minimumSize,
			0,
		);
	}

	get maximumSize(): number {
		const layout = this.options.independentLayout;
		if (layout) return layout.viewCount ? layout.viewCount * layout.maximumSize : 0;
		return this.visibleItems().reduce(
			(total, item) => total + item.view.maximumSize,
			0,
		);
	}

	addView(
		view: TView,
		sizing: number | Sizing,
		index = this.items.length,
		skipLayout = false,
	): void {
		this.insertView(view, sizing, index, skipLayout);
		this.rebuildSashes();
		if (skipLayout) return;
		if (this.didLayout) this.render();
	}

	/** Append a group of panes with a single sash rebuild and layout pass. */
	addViews(views: readonly { view: TView; sizing: number | Sizing; }[]): void {
		if (!views.length) return;
		try {
			for (const { view, sizing } of views) this.insertView(view, sizing, this.items.length);
		} finally {
			this.rebuildSashes();
			if (this.didLayout) this.render();
		}
	}

	private insertView(view: TView, sizing: number | Sizing, index: number, deferred = false): void {
		if (this.options.independentLayout) throw new Error('The external SplitView layout owns its views');
		if (this.views.has(view)) {
			throw new Error('SplitView cannot contain the same view twice');
		}
		if (!Number.isInteger(index) || index < 0 || index > this.items.length) {
			throw new RangeError(`SplitView view index is out of range: ${index}`);
		}
		validateViewConstraints(view);
		this.proportionalSizes = undefined;
		if (typeof sizing !== 'number' && sizing.type === 'auto') {
			sizing = this.areViewsDistributed() ? { type: 'distribute' } : { type: 'split', index: sizing.index };
		}
		const resolved = this.resolveSizing(sizing);
		const item: ViewItem<TView> = {
			view,
			index,
			offset: 0,
			size: resolved.visible ? clamp(
				resolved.size,
				view.minimumSize,
				view.maximumSize,
			) : 0,
			weight: resolved.weight ?? resolved.size,
			preferredSize: view.preserveSize ? resolved.size : undefined,
			visible: resolved.visible,
			cachedVisibleSize: resolved.visible ? undefined : resolved.size,
			changeListener: undefined,
		};
		this.items.splice(index, 0, item);
		this.views.add(view);
		if (!this.options.getRenderRange) this.mountPane(item, this.el.children[index] ?? null);
		view.setVisible?.(item.visible);
		item.changeListener = view.onDidChange((preferredSize) => {
			validateViewConstraints(view);
			if (!this.didLayout && preferredSize === undefined) {
				this.updateGeometry();
				this.positionSashes();
				return;
			}
			if (preferredSize === undefined) {
				this.restorePreferredSizes();
				this.fitToSize();
			} else {
				this.resizeView(this.indexOf(view), preferredSize);
				return;
			}
			this.render();
		});
		if (deferred) {
			this.distributeOnLayout = false;
			return;
		}
		const distribute = typeof sizing !== 'number' && sizing.type === 'distribute';
		if (!this.didLayout) {
			// A mixed initial layout must honor explicit sizes, such as a saved sidebar width.
			if (resolved.visible && !distribute) this.distributeOnLayout = false;
		} else if (distribute) {
			this.distributeSizes();
		} else {
			this.restorePreferredSizes();
			this.fitToSize(typeof sizing === 'number' ? item : undefined, typeof sizing === 'number');
			this.saveSplitWeights();
		}
	}

	/** Grid commits the enclosing tree layout after all affected branches have been updated. */
	spliceViews(index: number, deleteCount: number, entries: readonly { view: TView; sizing: number | Sizing; }[]): void {
		if (this.options.independentLayout) throw new Error('The external SplitView layout owns its views');
		for (let i = 0; i < deleteCount; i++) this.detachView(index);
		for (const [offset, entry] of entries.entries()) this.insertView(entry.view, entry.sizing, index + offset, true);
		this.rebuildSashes();
	}

	private detachView(index: number): TView {
		const item = this.item(index);
		this.proportionalSizes = undefined;
		this.items.splice(index, 1);
		this.views.delete(item.view);
		this.mounted.delete(index);
		item.changeListener?.dispose();
		item.container?.remove();
		return item.view;
	}

	removeView(index: number, sizing?: Sizing): TView {
		if (sizing?.type === 'auto') sizing = this.areViewsDistributed() ? { type: 'distribute' } : { type: 'split', index: sizing.index };
		const recipient = sizing?.type === 'split' ? this.item(sizing.index) : undefined;
		const removed = this.item(index);
		const view = this.detachView(index);
		if (recipient?.visible) {
			recipient.size += removed.size;
			recipient.weight += removed.weight;
		}
		if (sizing?.type === 'distribute') {
			if (this.didLayout) this.distributeSizes();
			else this.distributeOnLayout = true;
		} else if (this.didLayout) {
			this.restorePreferredSizes();
			this.fitToSize();
		}
		this.rebuildSashes();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
		return view;
	}

	removeAllViews(): TView[] {
		const views = this.items.map(item => item.view);
		this.spliceViews(0, views.length, []);
		this.distributeOnLayout = true;
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
		return views;
	}

	swapViews(from: number, to: number): void {
		if (from === to) return;
		const first = this.item(from), second = this.item(to);
		const focused = this.el.ownerDocument.activeElement;
		[this.items[from], this.items[to]] = [second, first];
		// Sizes belong to the slots. Visibility and a hidden pane's cache travel with the pane.
		if (first.visible && second.visible) {
			[first.size, second.size] = [second.size, first.size];
			[first.weight, second.weight] = [second.weight, first.weight];
			this.proportionalSizes = undefined;
			if (this.didLayout) this.fitToSize();
		}
		for (const index of [from, to].sort((a, b) => b - a)) {
			const pane = this.items[index]!.container;
			if (pane) this.el.insertBefore(pane, this.items.slice(index + 1).find(item => item.container)?.container ?? null);
		}
		this.rebuildSashes();
		if (this.didLayout) this.render();
		if (focused && this.el.contains(focused)) (focused as HTMLElement).focus({ preventScroll: true });
		this._onDidChangeViewSizes.fire();
	}

	moveView(from: number, to: number): void {
		const item = this.item(from);
		this.item(to);
		if (from === to) return;
		const focused = this.el.ownerDocument.activeElement;
		this.items.splice(from, 1);
		this.items.splice(to, 0, item);
		if (item.container) {
			let next = this.items[to + 1]?.container;
			if (!next && this.options.getRenderRange) {
				for (let i = to + 2; i < this.items.length && !next; i++) next = this.items[i]!.container;
			}
			this.el.insertBefore(item.container, next ?? null);
			if (focused && item.container.contains(focused)) (focused as HTMLElement).focus();
		}
		this.rebuildSashes();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
	}

	layout(size: number, layoutContext?: TLayoutContext): void {
		assertNonNegativeFinite(size, 'size');
		this.context = layoutContext;
		if (this.options.independentLayout) {
			this.size = size;
			this.didLayout = true;
			this.renderWindow(this.options.getRenderRange?.(true) ?? { start: 0, end: this.length }, true);
			return;
		}
		if (this.options.preserveSplitWeights) {
			const visible = this.visibleItems();
			const total = visible.reduce((sum, item) => sum + item.weight, 0);
			if (total > 0) {
				for (const item of visible) item.size = size * (item.weight / total);
			}
		} else if ((this.options.proportionalLayout ?? true) && this.size > 0 && (size !== this.size || !this.didLayout)) {
			const visible = this.visibleItems();
			this.proportionalSizes ??= new Map(visible.map(item => [item, this.didLayout ? item.size : item.weight]));
			const fixed = visible.reduce((sum, item) => item.view.proportionalLayout === false ? sum + item.size : sum, 0);
			const flexible = visible.filter(item => item.view.proportionalLayout !== false);
			const total = flexible.reduce((sum, item) => sum + this.proportionalSizes!.get(item)!, 0);
			if (total > 0) {
				const scale = Math.max(0, size - fixed) / total;
				for (const item of flexible) item.size = this.proportionalSizes.get(item)! * scale;
			}
		}
		this.size = size;
		this.didLayout = true;
		if (this.distributeOnLayout) {
			this.distributeOnLayout = false;
			this.distributeSizes();
		} else {
			this.restorePreferredSizes();
			this.fitToSize();
		}
		this.render();
	}

	getViewSize(index: number): number {
		if (index < 0 || index >= this.length) return -1;
		return this.options.independentLayout?.getViewSize(index) ?? this.item(index).size;
	}

	/** Primary-axis offset from the most recent layout, in fractional CSS pixels. */
	getViewOffset(index: number): number {
		return this.options.independentLayout?.getViewOffset(index) ?? this.item(index).offset;
	}

	/** Size to use when saving or rearranging the split. */
	getViewLayoutSize(index: number): number {
		if (this.options.independentLayout) return this.getViewSize(index);
		const item = this.item(index);
		return item.preferredSize ?? (this.options.preserveSplitWeights ? item.weight : item.cachedVisibleSize ?? item.size);
	}

	private saveSplitWeights(): void {
		this.proportionalSizes = undefined;
		if (!this.options.preserveSplitWeights) return;
		const visible = this.visibleItems();
		const total = visible.reduce((sum, item) => sum + item.weight, 0);
		const scale = this.size > 0 && total > 0 ? total / this.size : 1;
		for (const item of visible) item.weight = item.size * scale;
	}

	getViewCachedVisibleSize(index: number): number | undefined {
		if (this.options.independentLayout) return undefined;
		return this.item(index).cachedVisibleSize;
	}

	isViewVisible(index: number): boolean {
		if (this.options.independentLayout) return index >= 0 && index < this.length;
		return this.item(index).visible;
	}

	setViewVisible(index: number, visible: boolean): void {
		const item = this.item(index);
		if (item.visible === visible) return;
		this.proportionalSizes = undefined;
		const size = visible ? item.preferredSize ?? item.cachedVisibleSize ?? item.view.minimumSize : 0;
		item.cachedVisibleSize = visible ? undefined : item.size;
		item.size = visible ? clamp(size, item.view.minimumSize, item.view.maximumSize) : 0;
		item.visible = visible;
		if (item.container) item.container.hidden = !visible;
		item.view.setVisible?.(visible);
		if (this.didLayout) {
			this.restorePreferredSizes();
			this.fitToSize(visible && item.preferredSize === undefined ? item : undefined);
			this.render();
		}
		this._onDidChangeViewSizes.fire();
	}

	resizeView(index: number, requestedSize: number): void {
		assertNonNegativeFinite(requestedSize, 'view size');
		const layout = this.options.independentLayout;
		if (layout) {
			if (layout.readOnly || index < 0 || index >= layout.viewCount) return;
			const size = clamp(requestedSize, layout.minimumSize, layout.maximumSize);
			if (size === layout.getViewSize(index)) return;
			layout.setViewSize(index, size);
			this._onDidChangeViewSizes.fire();
			return;
		}
		const item = this.item(index);
		if (item.preferredSize !== undefined) item.preferredSize = Math.min(requestedSize, item.view.maximumSize);
		if (!item.visible) {
			item.weight = requestedSize;
			item.cachedVisibleSize = clamp(
				requestedSize,
				item.view.minimumSize,
				item.view.maximumSize,
			);
			return;
		}
		this.distributeOnLayout = false;
		// Virtual splits can seed many individual widths before the first layout.
		if (this.didLayout || !this.options.getRenderRange) this.restorePreferredSizes();
		item.size = clamp(
			requestedSize,
			item.view.minimumSize,
			item.view.maximumSize,
		);
		if (this.didLayout) this.fitToSize(item, true);
		this.saveSplitWeights();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
	}

	distributeViewSizes(): void {
		if (!this.didLayout) {
			this.distributeOnLayout = true;
			return;
		}
		if (!this.distributeSizes()) return;
		this.render();
		this._onDidChangeViewSizes.fire();
	}

	private distributeSizes(): boolean {
		const flexible: ViewItem<TView>[] = [];
		let remaining = this.size;
		for (const item of this.items) {
			if (!item.visible) continue;
			validateViewConstraints(item.view);
			if (isResizable(item)) flexible.push(item);
			else {
				item.size = item.view.minimumSize;
				remaining -= item.size;
			}
		}
		if (!flexible.length) return false;
		const share = Math.max(0, remaining) / flexible.length;
		for (const item of flexible) {
			item.size = clamp(share, item.view.minimumSize, item.view.maximumSize);
			remaining -= item.size;
		}
		distributeByPriority(flexible, remaining, 'distribute');
		for (const item of flexible) {
			if (item.preferredSize !== undefined) item.preferredSize = item.size;
		}
		this.saveSplitWeights();
		return true;
	}

	/**
	 * Resets an independent view to its default size or splits space evenly between the nearest resizable views.
	 * Unrelated views retain their current sizes.
	 */
	resetSash(boundaryIndex: number, leadingSize?: number): void {
		const layout = this.options.independentLayout;
		if (layout) {
			if (leadingSize === undefined) this.resetIndependentView(layout, boundaryIndex);
			else this.resizeView(boundaryIndex, leadingSize);
			return;
		}
		if (!Number.isInteger(boundaryIndex) || boundaryIndex < 0 || boundaryIndex >= this.items.length - 1) {
			throw new RangeError(`SplitView sash boundary is out of range: ${boundaryIndex}`);
		}
		if (!this.didLayout) return;
		const before = this.findResizableItem(boundaryIndex, -1);
		const after = this.findResizableItem(boundaryIndex + 1, 1);
		if (!before || !after) return;
		const total = before.size + after.size;
		const beforeSize = resetLeadingViewSize(total, before, after, leadingSize);
		before.size = beforeSize;
		after.size = total - beforeSize;
		if (before.preferredSize !== undefined) before.preferredSize = before.size;
		if (after.preferredSize !== undefined) after.preferredSize = after.size;
		this.saveSplitWeights();
		this.render();
		this._onDidChangeViewSizes.fire();
	}

	private resolveSizing(
		sizing: number | Sizing,
	): { readonly size: number; readonly weight?: number; readonly visible: boolean; } {
		if (typeof sizing === 'number') {
			assertNonNegativeFinite(sizing, 'initial view size');
			return { size: sizing, visible: true };
		}
		if (sizing.type === 'invisible') {
			assertNonNegativeFinite(
				sizing.cachedVisibleSize,
				'cached visible size',
			);
			return { size: sizing.cachedVisibleSize, visible: false };
		}
		if (sizing.type === 'split') {
			const target = this.item(sizing.index);
			const size = target.size / 2;
			target.size -= size;
			// The saved weight can differ from the current pixel size after a resize.
			target.weight /= 2;
			return { size, weight: target.weight, visible: true };
		}
		if (sizing.type !== 'distribute') {
			throw new TypeError('SplitView sizing has an unknown type');
		}
		const visible = this.visibleItems();
		return {
			size: visible.length === 0
				? this.size
				: visible.reduce((total, item) => total + item.size, 0) /
				visible.length,
			visible: true,
		};
	}

	private restorePreferredSizes(): void {
		for (const item of this.items) {
			if (item.visible && item.preferredSize !== undefined) item.size = item.preferredSize;
		}
	}

	private fitToSize(protectedItem?: ViewItem<TView>, preferTrailing = false): void {
		const visible = this.visibleItems();
		let total = 0;
		for (const item of visible) {
			validateViewConstraints(item.view);
			item.size = clamp(
				item.size,
				item.view.minimumSize,
				item.view.maximumSize,
			);
			total += item.size;
		}
		const delta = this.size - total;
		if (Math.abs(delta) <= 0.001) return;
		// An explicit size request preserves earlier siblings. Window layout can
		// still share free space, while the requested pane stays protected here.
		const allocate = preferTrailing ? distributeInOrder : distributeByPriority;
		const remaining = allocate(protectedItem ? visible.filter(item => item !== protectedItem) : visible, delta);
		if (protectedItem && Math.abs(remaining) > 0.001) {
			protectedItem.size = clamp(protectedItem.size + remaining, protectedItem.view.minimumSize, protectedItem.view.maximumSize);
		}
	}

	private render(): void {
		const animated = this.el.classList.contains('animated') && !isReducedMotion(this.el) && typeof this.el.animate === 'function';
		const axis = this.orientation === Orientation.HORIZONTAL ? 'left' : 'top';
		const extent = this.orientation === Orientation.HORIZONTAL ? 'width' : 'height';
		const nodes = animated ? [...this.items.filter(item => item.visible && item.container).map(item => item.container!), ...Array.from(this.sashesByIndex, ([, item]) => item.sash.element)] : [];
		const interrupted = animated && this.geometryAnimations.some(animation =>
			animation.playState === 'running' || animation.playState === 'paused',
		);
		// Settled boundaries already have exact inline allocations. Only an interruption
		// needs the painted position before cancelling its animation; avoid flushing layout otherwise.
		const origin = interrupted ? this.el.getBoundingClientRect()[axis] : 0;
		const previousGeometry = nodes.map(node => {
			if (interrupted) {
				const bounds = node.getBoundingClientRect();
				return {
					position: bounds[axis] - origin + (node.classList.contains('ash-sash') ? bounds[extent] / 2 : 0),
					size: bounds[extent],
				};
			}
			return {
				position: Number.parseFloat(node.style[axis]),
				size: Number.parseFloat(node.style[extent]),
			};
		});
		this.cancelGeometryAnimations();
		this.updateGeometry();
		if (this.options.getRenderRange) {
			this.renderWindow(this.options.getRenderRange(true), true);
		} else {
			for (const item of this.items) this.layoutPane(item);
			this.positionSashes();
		}
		if (!animated) { return; }
		for (const [index, node] of nodes.entries()) {
			if (node.parentElement !== this.el) continue;
			const previous = previousGeometry[index]!;
			const isSash = node.classList.contains('ash-sash');
			// A newly mounted boundary has no previous allocation to animate from.
			if (!Number.isFinite(previous.position) || (!isSash && !Number.isFinite(previous.size))) continue;
			if (
				previous.position === Number.parseFloat(node.style[axis]) &&
				(isSash || previous.size === Number.parseFloat(node.style[extent]))
			) {
				continue;
			}
			const from = { [axis]: `${previous.position}px` };
			const to = { [axis]: node.style[axis] };
			if (!isSash) {
				from[extent] = `${previous.size}px`;
				to[extent] = node.style[extent];
			}
			// Native pending animations share their first frame. Backdating to the document clock
			// lets synchronous content work consume the opening frames before anything is painted.
			// A short ease-out also avoids concentrating a large pane displacement in its middle frames.
			const animation = animateElement(node, [from, to], {
				duration: 150,
				easing: 'ease-out',
				fill: 'none',
			});
			if (animation) {
				this.geometryAnimations.push(animation);
			}
		}
	}

	private cancelGeometryAnimations(): void {
		for (const animation of this.geometryAnimations) animation.cancel();
		this.geometryAnimations.length = 0;
	}

	private updateGeometry(): void {
		if (this.options.independentLayout) return;
		// Reindex retained panes after a move, insertion or removal.
		this.mounted.clear();
		let offset = 0;
		for (const [index, item] of this.items.entries()) {
			item.index = index;
			if (this.options.getRenderRange && item.container) this.mounted.set(index, item);
			item.offset = offset;
			if (item.visible) offset += item.size;
		}
		this.sashStates = computeSashStates(this.items, offset, this.startSnappingEnabled, this.endSnappingEnabled);
	}

	private mountPane(item: Pane, next: Element | null): void {
		const container = h(this.el.ownerDocument, 'div');
		container.className = 'ash-split-view-pane';
		container.classList.toggle('ash-split-view-pane-overflow-visible', item.view.paneOverflow === 'visible');
		container.hidden = !item.visible;
		container.append(item.view.element);
		this.el.insertBefore(container, next);
		item.container = container;
		if (this.renderRange) this.mounted.set(item.index, item);
	}

	private layoutPane(item: Pane): void {
		const { index, container } = item;
		if (!container || !item.visible) return;
		const offset = this.getViewOffset(index);
		const size = this.getViewSize(index);
		if (this.el.classList.contains('ash-split-view-separator-border')) {
			container.classList.toggle('ash-split-view-pane-with-separator', offset > 0 && size > 0);
		}
		const horizontal = this.orientation === Orientation.HORIZONTAL;
		container.style.left = horizontal ? `${offset}px` : '0px';
		container.style.top = horizontal ? '0px' : `${offset}px`;
		container.style.width = `${horizontal ? size : this.orthogonalSize}px`;
		container.style.height = `${horizontal ? this.orthogonalSize : size}px`;
		item.view.layout(size, offset, this.context);
	}

	/** Update mounted views after scrolling without remeasuring the split. */
	refreshRenderRange(): void {
		if (this.didLayout && this.options.getRenderRange) this.renderWindow(this.options.getRenderRange(false), false);
	}

	private renderWindow(range: RenderRange, resized: boolean): void {
		const start = clamp(range.start, 0, this.length);
		const end = clamp(range.end, start, this.length);
		const pinned = clamp(range.pinned ?? 0, 0, start);
		if (!resized && this.renderRange?.start === start && this.renderRange.end === end && this.renderRange.pinned === pinned) return;
		this.renderRange = { start, end, pinned };
		this.releaseOutsideRange(this.renderRange, this.el.ownerDocument.activeElement);

		// Insert only new panes, in index order, leaving focused DOM in place.
		let next: Element | null = this.el.children[this.mounted.size] ?? null;
		for (const item of this.mounted.values()) {
			if (item.index >= end) next = item.container!;
			if (resized) this.layoutPane(item);
		}
		for (const index of renderIndices(this.renderRange, this.length)) {
			let item = this.mounted.get(index);
			if (!item) {
				const layout = this.options.independentLayout;
				item = layout ? { index, visible: true, view: layout.createView(index) } : this.items[index]!;
				this.mountPane(item, next);
				this.layoutPane(item);
			}
			next = item.container!;
		}
		this.positionSashes(resized);
	}

	private releaseOutsideRange({ start, end, pinned = 0 }: RenderRange, focused: Node | null): void {
		for (const [index, item] of this.mounted) {
			if (index < pinned || (index >= start && index < end) || (index < this.length && item.container!.contains(focused))) continue;
			this.mounted.delete(index);
			item.container!.remove();
			item.container = undefined;
		}
		for (const [index, item] of this.sashesByIndex) {
			if (index < pinned || (index >= start && index < end) || (index < this.length && (item.active || item.sash.element.contains(focused)))) continue;
			this.sashesByIndex.deleteAndDispose(index);
		}
	}

	private rebuildSashes(): void {
		this.sashesByIndex.clearAndDisposeAll();
		// Eager splits expose their sashes before the first layout and inside view.layout().
		if (!this.options.getRenderRange) {
			this.updateGeometry();
			this.positionSashes();
		}
	}

	private addSash(boundaryIndex: number): Sash {
		const layout = this.options.independentLayout;
		const position = (): number => layout
			? layout.getViewOffset(boundaryIndex) + layout.getViewSize(boundaryIndex)
			: this.items[boundaryIndex + 1]!.offset;
		const sash = new Sash(
			this.el,
			this.orientation === Orientation.HORIZONTAL
				? { getVerticalSashLeft: position, getVerticalSashTop: () => 0, getVerticalSashHeight: () => this.orthogonalSize }
				: { getHorizontalSashTop: position, getHorizontalSashLeft: () => 0, getHorizontalSashWidth: () => this.orthogonalSize },
			{ orientation: this.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL, presentation: this._sashPresentation },
		);
		sash.coalescePointerMoves = this.options.coalescePointerMoves === true && typeof this.el.ownerDocument.defaultView?.requestAnimationFrame === 'function';
		sash.orthogonalStartSash = this._orthogonalStartSash;
		sash.orthogonalEndSash = this._orthogonalEndSash;
		const item = this.sashesByIndex.set(boundaryIndex, new SashItem(sash));
		item.add(sash.onDidStart(() => {
			item.active = true;
			this.el.classList.remove('animated');
			this.cancelGeometryAnimations();
		}));
		if (layout) {
			this.bindIndependentSash(item, boundaryIndex, layout);
		} else {
			this.bindSplitSash(item, boundaryIndex);
		}
		item.add(sash.onDidEnd(() => {
			item.active = false;
			if (this.renderRange) this.releaseOutsideRange(this.renderRange, this.el.ownerDocument.activeElement);
		}));
		return sash;
	}

	private bindIndependentSash(item: SashItem, index: number, layout: IIndependentSplitViewLayout): void {
		const { sash } = item;
		const label = layout.getSashLabel?.(index);
		if (label) sash.element.setAttribute('aria-label', label);
		let start = 0;
		item.add(sash.onDidStart(() => start = layout.getViewSize(index)));
		item.add(sash.onDidChange(event => {
			const delta = this.orientation === Orientation.HORIZONTAL ? event.currentX - event.startX : event.currentY - event.startY;
			this.resizeView(index, Math.max(0, start + delta));
		}));
		item.add(sash.onDidEnd(() => {
			if (!layout.readOnly && index < layout.viewCount && start !== layout.getViewSize(index)) this._onDidSashChange.fire(index);
		}));
		item.add(sash.onDidReset(() => {
			if (this.resetIndependentView(layout, index)) this._onDidSashReset.fire(index);
		}));
	}

	private resetIndependentView(layout: IIndependentSplitViewLayout, index: number): boolean {
		if (layout.readOnly || index < 0 || index >= layout.viewCount) return false;
		if (layout.resetViewSize) {
			if (!layout.resetViewSize(index)) return false;
			this._onDidChangeViewSizes.fire();
		} else {
			if (layout.getViewSize(index) === layout.defaultSize) return false;
			this.resizeView(index, layout.defaultSize);
		}
		return true;
	}

	private bindSplitSash(item: SashItem, boundaryIndex: number): void {
		const { sash } = item;
		let dragState: SashDragState | undefined;
		item.add(sash.onDidStart(() => {
			const initialItems = this.getResizeItems();
			dragState = { initialItems, snapshot: initialItems, baseline: 0, altKey: undefined, resized: false };
		}));
		item.add(sash.onDidChange((event) => {
			if (!dragState) return;
			const delta = this.orientation === Orientation.HORIZONTAL ? event.currentX - event.startX : event.currentY - event.startY;
			if (event.input === 'pointer' && dragState.altKey !== undefined && dragState.altKey !== event.altKey) {
				dragState.snapshot = this.getResizeItems();
				dragState.baseline = delta;
			}
			if (event.input === 'pointer') dragState.altKey = event.altKey;
			this.resizeAtBoundary(boundaryIndex, dragState, {
				...event,
				delta: event.input === 'pointer' ? delta - dragState.baseline : delta,
			});
		}));
		item.add(sash.onDidEnd(() => {
			const state = dragState;
			dragState = undefined;
			if (state?.resized) this.saveSashPreferredSizes(state.initialItems);
			this.saveSplitWeights();
			this._onDidSashChange.fire(boundaryIndex);
		}));
		item.add(sash.onDidReset(() => this.handleSashReset(boundaryIndex)));
	}

	private resizeAtBoundary(boundaryIndex: number, drag: SashDragState, event: Pick<SplitViewResizeOptions, 'delta' | 'input' | 'altKey'>): void {
		const resizedItems = solveSashResize(drag.snapshot, {
			boundaryIndex,
			delta: event.delta,
			input: event.input,
			altKey: this.options.inverseAltBehavior ? !event.altKey : event.altKey,
			startSnappingEnabled: this.startSnappingEnabled,
			endSnappingEnabled: this.endSnappingEnabled,
		});
		const visibilityChanges: Array<{ readonly item: ViewItem<TView>; readonly visible: boolean; }> = [];
		let sizeChanged = false;
		for (const [index, resized] of resizedItems.entries()) {
			const item = this.item(index);
			if (item.size !== resized.size) sizeChanged = true;
			if (item.visible !== resized.visible) {
				item.visible = resized.visible;
				if (item.container) item.container.hidden = !resized.visible;
				visibilityChanges.push({ item, visible: resized.visible });
			}
			item.size = resized.size;
			item.cachedVisibleSize = resized.cachedVisibleSize;
		}
		// The first move also refreshes constraints that changed between drags.
		if (drag.resized && !sizeChanged && visibilityChanges.length === 0) return;
		drag.resized = true;
		for (const { item, visible } of visibilityChanges) {
			item.view.setVisible?.(visible);
		}
		this.fitToSize();
		this.render();
		this._onDidChangeViewSizes.fire();
	}

	resizeSash(index: number, delta: number): void {
		if (!Number.isFinite(delta) || !Number.isInteger(index) || index < 0 || index >= this.length || !delta) return;
		if (this.options.independentLayout) {
			this.resizeView(index, this.getViewSize(index) + Math.max(-this.getViewSize(index), delta));
			return;
		}
		if (index === this.length - 1) return;
		const initialItems = this.getResizeItems();
		this.resizeAtBoundary(index, { initialItems, snapshot: initialItems, baseline: 0, altKey: false, resized: false },
			{ input: 'keyboard', delta, altKey: false });
		this.saveSashPreferredSizes(initialItems);
		this.saveSplitWeights();
	}

	isViewExpanded(index: number): boolean {
		const target = this.item(index);
		return target.visible && this.items.every(item => item === target || !item.visible || item.size <= item.view.minimumSize);
	}

	areViewsDistributed(): boolean {
		let min = Infinity, max = -Infinity;
		for (const item of this.items) {
			if (!item.visible || !isResizable(item)) continue;
			min = Math.min(min, item.size);
			max = Math.max(max, item.size);
			if (max - min > 1) return false;
		}
		return true;
	}

	/** Grid maximization temporarily changes sizes and visibility while retaining the same panes. */
	captureLayout(): () => void {
		const size = this.size;
		const proportions = this.proportionalSizes;
		const distribute = this.distributeOnLayout;
		const panes = this.items.map(({ size, weight, preferredSize, visible, cachedVisibleSize }) =>
			({ size, weight, preferredSize, visible, cachedVisibleSize }));
		return () => {
			this.size = size;
			this.proportionalSizes = proportions;
			this.distributeOnLayout = distribute;
			this.items.forEach((item, index) => {
				const previous = item.visible;
				Object.assign(item, panes[index]);
				if (item.container) item.container.hidden = !item.visible;
				if (previous !== item.visible) item.view.setVisible?.(item.visible);
			});
		};
	}

	get contentSize(): number {
		const last = this.length - 1;
		return last < 0 ? 0 : this.getViewOffset(last) + this.getViewSize(last);
	}

	revealView(index: number): void {
		const horizontal = this.orientation === Orientation.HORIZONTAL;
		const start = this.getViewOffset(index);
		const end = start + this.getViewSize(index);
		const offset = horizontal ? this.el.scrollLeft : this.el.scrollTop;
		const next = start < offset ? start : end > offset + this.size ? Math.min(start, end - this.size) : offset;
		if (horizontal) this.el.scrollLeft = next;
		else this.el.scrollTop = next;
	}

	private handleSashReset(boundaryIndex: number): void {
		const items = this.getResizeItems();
		const before = findFirstSnapIndex(items, Array.from({ length: boundaryIndex + 1 }, (_, index) => boundaryIndex - index));
		const after = findFirstSnapIndex(items, Array.from({ length: items.length - boundaryIndex - 1 }, (_, index) => boundaryIndex + index + 1));
		if (before !== undefined && !items[before]!.visible) return;
		if (after !== undefined && !items[after]!.visible) return;
		this._onDidSashReset.fire(boundaryIndex);
	}

	private saveSashPreferredSizes(initialItems: readonly SplitViewResizeItem[]): void {
		const changed: number[] = [];
		for (const [index, item] of this.items.entries()) {
			if (!item.visible || item.preferredSize === undefined || item.size === initialItems[index]?.size || item.size === item.preferredSize) continue;
			item.preferredSize = item.size;
			changed.push(index);
		}
		for (const index of changed) this._onDidSashChangePreferredSize.fire(index);
	}

	private getResizeItems(): SplitViewResizeItem[] {
		return this.items.map((item) => ({
			size: item.size,
			cachedVisibleSize: item.cachedVisibleSize,
			minimumSize: item.view.minimumSize,
			maximumSize: item.view.maximumSize,
			visible: item.visible,
			snap: item.view.snap ?? false,
		}));
	}

	private positionSashes(resized = true): void {
		if ((this.options.getRenderRange || this.options.independentLayout) && !this.renderRange) return;
		const range = this.renderRange ?? { start: 0, end: this.length };
		const boundaryCount = this.options.independentLayout ? this.length : this.length - 1;
		// A handle belongs to the pane on its leading side. Focus and pointer
		// capture can keep a handle outside the current window.
		let following: HTMLElement | undefined;
		let followingIndex = this.length;
		for (const [index, { sash }] of this.sashesByIndex) {
			if (index >= range.end && index < followingIndex) {
				following = sash.element;
				followingIndex = index;
			}
		}
		for (const index of renderIndices(range, boundaryCount)) {
			if (!this.options.independentLayout && this.sashStates[index] === undefined) continue;
			let sash = this.sashesByIndex.get(index)?.sash;
			if (!sash) {
				sash = this.addSash(index);
				if (following) this.el.insertBefore(sash.element, following);
				if (!resized) this.layoutSash(index, sash);
			}
			following = sash.element;
		}
		if (resized) {
			for (const [index, { sash }] of this.sashesByIndex) this.layoutSash(index, sash);
		}
	}

	private layoutSash(index: number, sash: Sash): void {
		sash.layout();
		const layout = this.options.independentLayout;
		if (layout) {
			const size = layout.getViewSize(index);
			sash.state = layout.readOnly || layout.minimumSize === layout.maximumSize ? SashState.Disabled
				: size <= layout.minimumSize ? SashState.AtMinimum
					: size >= layout.maximumSize ? SashState.AtMaximum : SashState.Enabled;
			sash.element.setAttribute('aria-valuemin', String(layout.minimumSize));
			sash.element.setAttribute('aria-valuemax', String(layout.maximumSize));
			sash.element.setAttribute('aria-valuenow', String(size));
			return;
		}
		sash.state = this.sashStates[index] ?? SashState.Disabled;
		const previous = this.items[index]!;
		const next = this.items[index + 1]!;
		if (previous.visible && next.visible) {
			sash.element.setAttribute(
				'aria-valuemin',
				String(previous.view.minimumSize),
			);
			sash.element.setAttribute(
				'aria-valuemax',
				String(Math.min(
					previous.view.maximumSize,
					previous.size + next.size - next.view.minimumSize,
				)),
			);
			sash.element.setAttribute('aria-valuenow', String(previous.size));
		} else {
			sash.element.removeAttribute('aria-valuemin');
			sash.element.removeAttribute('aria-valuemax');
			sash.element.removeAttribute('aria-valuenow');
		}
	}

	private visibleItems(): ViewItem<TView>[] {
		return this.items.filter((item) => item.visible);
	}

	private findResizableItem(startIndex: number, direction: -1 | 1): ViewItem<TView> | undefined {
		for (let index = startIndex; index >= 0 && index < this.items.length; index += direction) {
			const item = this.items[index];
			if (item?.visible && isResizable(item)) return item;
		}
		return undefined;
	}

	private indexOf(view: TView): number {
		const index = this.items.findIndex((item) => item.view === view);
		if (index < 0) throw new Error('SplitView view is not registered');
		return index;
	}

	private item(index: number): ViewItem<TView> {
		const item = this.items[index];
		if (!item) throw new RangeError(`SplitView view index is out of range: ${index}`);
		return item;
	}
}

function distributeByPriority(
	items: readonly ViewItem[],
	delta: number,
	mode: 'resize' | 'distribute' = 'resize',
): number {
	for (const priority of [LayoutPriority.High, LayoutPriority.Normal, LayoutPriority.Low] as const) {
		if (Math.abs(delta) <= 0.001) break;
		const peers = items.filter(item => (item.view.priority ?? LayoutPriority.Normal) === priority);
		delta = distributeDelta(peers, delta, mode);
	}
	return delta;
}

function distributeDelta(items: ViewItem[], delta: number, mode: 'resize' | 'distribute'): number {
	// Distribution shares the full budget. Keep it intact until a pane reaches
	// a limit so intermediate fractional sizes don't accumulate rounding errors.
	let budget = mode === 'distribute' ? items.reduce((sum, item) => sum + item.size, delta) : delta;
	while (Math.abs(delta) > 0.001) {
		items = items.filter(item => {
			if (delta > 0 ? item.size < item.view.maximumSize : item.size > item.view.minimumSize) return true;
			if (mode === 'distribute') budget -= item.size;
			return false;
		});
		if (!items.length) break;
		const share = budget / items.length;
		delta = 0;
		for (const item of items) {
			const requested = mode === 'distribute' ? share : item.size + share;
			item.size = clamp(requested, item.view.minimumSize, item.view.maximumSize);
			delta += requested - item.size;
		}
		if (mode === 'resize') budget = delta;
	}
	return delta;
}

function distributeInOrder(items: readonly ViewItem[], delta: number): number {
	for (const priority of [LayoutPriority.High, LayoutPriority.Normal, LayoutPriority.Low]) {
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index]!;
			if ((item.view.priority ?? LayoutPriority.Normal) !== priority) continue;
			const size = clamp(item.size + delta, item.view.minimumSize, item.view.maximumSize);
			delta -= size - item.size;
			item.size = size;
			if (Math.abs(delta) < 0.001) return 0;
		}
	}
	return delta;
}

function validateViewConstraints(view: IView<unknown>): void {
	assertNonNegativeFinite(view.minimumSize, 'view minimum size');
	if (
		typeof view.maximumSize !== 'number' ||
		Number.isNaN(view.maximumSize) ||
		view.maximumSize < view.minimumSize
	) {
		throw new RangeError(
			'SplitView view maximum size must be at least its minimum size',
		);
	}
}

function isResizable(item: ViewItem): boolean {
	return item.view.minimumSize < item.view.maximumSize;
}

function resetLeadingViewSize(total: number, leading: ViewItem, trailing: ViewItem, leadingSize?: number): number {
	const minimum = Math.max(
		leading.view.minimumSize,
		total - trailing.view.maximumSize,
	);
	const maximum = Math.min(
		leading.view.maximumSize,
		total - trailing.view.minimumSize,
	);
	return clamp(leadingSize ?? total / 2, minimum, maximum);
}

function assertNonNegativeFinite(value: number, name: string): void {
	if (!isFiniteNumber(value) || value < 0) {
		throw new RangeError(
			`SplitView ${name} must be a non-negative finite number`,
		);
	}
}

function solveSashResize(items: readonly SplitViewResizeItem[], options: SplitViewResizeOptions): readonly SplitViewResizeItem[] {
	if (options.altKey && options.input === 'pointer') {
		return solveSymmetricResize(items, options.boundaryIndex, options.delta);
	}
	const result = items.map((item) => ({ ...item }));
	const originalSizes = items.map((item) => item.size);
	const toggledSnapIndexes = new Set<number>();

	for (; ;) {
		const beforeIndexes = indexesBefore(options.boundaryIndex);
		const afterIndexes = indexesAfter(options.boundaryIndex, result.length);
		const { minimumDelta, maximumDelta } = resizeLimits(result, originalSizes, beforeIndexes, afterIndexes);
		const snapBeforeIndex = findFirstSnapIndex(result, beforeIndexes);
		const snapAfterIndex = findFirstSnapIndex(result, afterIndexes);
		const snapBeforeBlocked = snapBeforeIndex !== undefined && (toggledSnapIndexes.has(snapBeforeIndex) || !result[snapBeforeIndex]!.visible && snapBeforeIndex === 0 && !options.startSnappingEnabled);
		const snapAfterBlocked = snapAfterIndex !== undefined && (toggledSnapIndexes.has(snapAfterIndex) || !result[snapAfterIndex]!.visible && snapAfterIndex === result.length - 1 && !options.endSnappingEnabled);
		const snapBefore = snapBeforeBlocked ? undefined : snapBeforeIndex;
		const snapAfter = snapAfterBlocked ? undefined : snapAfterIndex;
		const snappedIndex = findSnapCandidate(result, options, minimumDelta, maximumDelta, snapBefore, snapAfter);
		if (snappedIndex === undefined) {
			applyResize(result, originalSizes, beforeIndexes, afterIndexes, clamp(options.delta, minimumDelta, maximumDelta));
			return result;
		}
		const item = result[snappedIndex]!;
		const visible = !item.visible;
		result[snappedIndex] = {
			...item,
			size: visible ? clamp(item.cachedVisibleSize ?? item.minimumSize, item.minimumSize, item.maximumSize) : 0,
			cachedVisibleSize: visible ? undefined : item.size,
			visible,
		};
		toggledSnapIndexes.add(snappedIndex);
	}
}

function solveSymmetricResize(items: readonly SplitViewResizeItem[], boundaryIndex: number, requestedDelta: number): readonly SplitViewResizeItem[] {
	const oppositeBoundaryIndex = boundaryIndex === items.length - 2 ? boundaryIndex - 1 : boundaryIndex + 1;
	if (oppositeBoundaryIndex < 0 || oppositeBoundaryIndex >= items.length - 1) {
		return solveWithoutSnapping(items, boundaryIndex, requestedDelta);
	}
	const targetIndex = boundaryIndex === items.length - 2 ? boundaryIndex : boundaryIndex + 1;
	const target = items[targetIndex]!;
	if (!target.visible) return solveWithoutSnapping(items, boundaryIndex, requestedDelta);
	const firstRange = sashRange(items, boundaryIndex);
	const oppositeRange = sashRange(items, oppositeBoundaryIndex);
	const growsWithDelta = targetIndex === boundaryIndex;
	const targetMinimumDelta = growsWithDelta
		? (target.minimumSize - target.size) / 2
		: (target.size - target.maximumSize) / 2;
	const targetMaximumDelta = growsWithDelta
		? (target.maximumSize - target.size) / 2
		: (target.size - target.minimumSize) / 2;
	const minimumDelta = Math.max(firstRange.minimumDelta, -oppositeRange.maximumDelta, targetMinimumDelta);
	const maximumDelta = Math.min(firstRange.maximumDelta, -oppositeRange.minimumDelta, targetMaximumDelta);
	if (minimumDelta > maximumDelta) return items.map((item) => ({ ...item }));
	const delta = clamp(requestedDelta, minimumDelta, maximumDelta);
	const result = items.map((item) => ({ ...item }));
	applyResizeAtBoundary(result, boundaryIndex, delta);
	applyResizeAtBoundary(result, oppositeBoundaryIndex, -delta);
	return result;
}

function solveWithoutSnapping(items: readonly SplitViewResizeItem[], boundaryIndex: number, requestedDelta: number): readonly SplitViewResizeItem[] {
	const result = items.map((item) => ({ ...item }));
	const range = sashRange(result, boundaryIndex);
	applyResizeAtBoundary(result, boundaryIndex, clamp(requestedDelta, range.minimumDelta, range.maximumDelta));
	return result;
}

function sashRange(items: readonly SplitViewResizeItem[], boundaryIndex: number): { readonly minimumDelta: number; readonly maximumDelta: number; } {
	const sizes = items.map((item) => item.size);
	return resizeLimits(items, sizes, indexesBefore(boundaryIndex), indexesAfter(boundaryIndex, items.length));
}

function applyResizeAtBoundary(items: SplitViewResizeItem[], boundaryIndex: number, delta: number): void {
	const sizes = items.map((item) => item.size);
	applyResize(items, sizes, indexesBefore(boundaryIndex), indexesAfter(boundaryIndex, items.length), delta);
}

/** Accumulate capacity from an outer edge towards a boundary. A visible
 * snap pane takes precedence over any hidden candidate on the same side. */
class SashCapacity {
	resizable = false;
	collapse = false;
	expand = false;
	visibleSnap = false;
	restore = false;

	add(item: ViewItem): void {
		const { view, visible, size } = item;
		const flexible = isResizable(item);
		this.resizable ||= flexible || !!view.snap || view.onDidChange !== Event.None;
		if (visible) {
			this.collapse ||= size > view.minimumSize;
			this.expand ||= size < view.maximumSize;
			this.visibleSnap ||= !!view.snap;
			if (flexible || this.visibleSnap) this.restore = false;
		} else if (view.snap && !this.visibleSnap) {
			this.restore = true;
		}
	}
}

/** Compute all boundaries in two linear passes, independent of mounted DOM. */
function computeSashStates(items: readonly ViewItem[], size: number, startSnapping: boolean, endSnapping: boolean): (SashState | undefined)[] {
	const states = new Array<SashState | undefined>(Math.max(0, items.length - 1));
	const trailing = [];
	const right = new SashCapacity();
	for (let i = items.length - 1; i > 0; i--) {
		right.add(items[i]!);
		trailing[i - 1] = { ...right };
	}
	const before = new SashCapacity();
	let overlaps = false;
	for (let i = 0; i < states.length; i++) {
		const item = items[i]!;
		const next = items[i + 1]!;
		before.add(item);
		const after = trailing[i]!;
		if (!before.resizable || !after.resizable) continue;
		// Keep only the leading enabled handle across hidden non-snapping panes.
		if (item.visible || item.view.snap) overlaps = false;
		let state = SashState.Disabled;
		if (!overlaps && (item.visible || next.visible)) {
			const shrink = before.collapse && after.expand;
			const grow = before.expand && after.collapse;
			if (shrink && grow) state = SashState.Enabled;
			else if (grow) state = SashState.AtMinimum;
			else if (shrink) state = SashState.AtMaximum;
			else if (before.restore && after.collapse && (next.offset > 0 || startSnapping)) state = SashState.AtMinimum;
			else if (after.restore && before.collapse && (next.offset < size || endSnapping)) state = SashState.AtMaximum;
		}
		states[i] = state;
		if (state !== SashState.Disabled) overlaps = true;
	}
	return states;
}

function findFirstSnapIndex(items: readonly SplitViewResizeItem[], indexes: readonly number[]): number | undefined {
	for (const index of indexes) {
		const item = items[index]!;
		if (item.visible && item.snap) return index;
	}
	for (const index of indexes) {
		const item = items[index]!;
		if (item.visible && item.maximumSize > item.minimumSize) return undefined;
		if (!item.visible && item.snap) return index;
	}
	return undefined;
}

function findSnapCandidate(items: readonly SplitViewResizeItem[], options: SplitViewResizeOptions, minimumDelta: number, maximumDelta: number, beforeIndex: number | undefined, afterIndex: number | undefined): number | undefined {
	if (beforeIndex !== undefined) {
		const item = items[beforeIndex]!;
		const threshold = Math.floor(item.minimumSize / 2);
		const crossesThreshold = item.visible
			? options.delta < minimumDelta - threshold
			: options.delta >= minimumDelta + threshold;
		const keyboardCrossesEdge = options.input === 'keyboard' && (item.visible ? options.delta < 0 && item.size <= item.minimumSize : options.delta > 0);
		if (crossesThreshold || keyboardCrossesEdge) return beforeIndex;
	}
	if (afterIndex !== undefined) {
		const item = items[afterIndex]!;
		const threshold = Math.floor(item.minimumSize / 2);
		const crossesThreshold = item.visible
			? options.delta >= maximumDelta + threshold
			: options.delta < maximumDelta - threshold;
		const keyboardCrossesEdge = options.input === 'keyboard' && (item.visible ? options.delta > 0 && item.size <= item.minimumSize : options.delta < 0);
		if (crossesThreshold || keyboardCrossesEdge) return afterIndex;
	}
	return undefined;
}

function resizeLimits(items: readonly SplitViewResizeItem[], originalSizes: readonly number[], beforeIndexes: readonly number[], afterIndexes: readonly number[]): { readonly minimumDelta: number; readonly maximumDelta: number; } {
	const minimumBefore = beforeIndexes.reduce((total, index) => total + effectiveMinimum(items[index]!) - originalSizes[index]!, 0);
	const maximumBefore = beforeIndexes.reduce((total, index) => total + items[index]!.maximumSize - originalSizes[index]!, 0);
	const maximumAfter = afterIndexes.reduce((total, index) => total + originalSizes[index]! - effectiveMinimum(items[index]!), 0);
	const minimumAfter = afterIndexes.reduce((total, index) => total + originalSizes[index]! - items[index]!.maximumSize, 0);
	return {
		minimumDelta: Math.max(minimumBefore, minimumAfter),
		maximumDelta: Math.min(maximumBefore, maximumAfter),
	};
}

function applyResize(items: SplitViewResizeItem[], originalSizes: readonly number[], beforeIndexes: readonly number[], afterIndexes: readonly number[], delta: number): void {
	let remaining = delta;
	for (const index of beforeIndexes) {
		const item = items[index]!;
		const size = clamp(originalSizes[index]! + remaining, effectiveMinimum(item), effectiveMaximum(item));
		remaining -= size - originalSizes[index]!;
		items[index] = { ...item, size };
	}
	remaining = delta;
	for (const index of afterIndexes) {
		const item = items[index]!;
		const size = clamp(originalSizes[index]! - remaining, effectiveMinimum(item), effectiveMaximum(item));
		remaining += size - originalSizes[index]!;
		items[index] = { ...item, size };
	}
}

function effectiveMinimum(item: SplitViewResizeItem): number {
	return item.visible ? item.minimumSize : 0;
}

function effectiveMaximum(item: SplitViewResizeItem): number {
	return item.visible ? item.maximumSize : 0;
}

function indexesBefore(boundaryIndex: number): number[] {
	return Array.from({ length: boundaryIndex + 1 }, (_, index) => boundaryIndex - index);
}

function indexesAfter(boundaryIndex: number, itemCount: number): number[] {
	return Array.from({ length: itemCount - boundaryIndex - 1 }, (_, index) => boundaryIndex + index + 1);
}

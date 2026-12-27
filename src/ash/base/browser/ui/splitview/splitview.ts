import './splitview.css';
import { Emitter, type Event } from '../../../common/event.js';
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
	readonly separatorBorder?: string;
}

interface RenderRange {
	readonly start: number;
	readonly end: number;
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
	createView(index: number): Pick<IView, 'element' | 'layout'>;
	getSashLabel?(index: number): string;
}

export interface ISplitViewOptions {
	/** Use an external layout with an independent trailing handle for every view, including the last. */
	readonly independentLayout?: IIndependentSplitViewLayout;
	/** Opt into windowed rendering. Called after offsets are ready, or on refreshRenderRange for scrolling.
	 * Return a half-open range of logical view indexes, including any overscan. */
	readonly getRenderRange?: (layoutChanged: boolean) => RenderRange;
	readonly orientation?: Orientation;
	/** Scales existing visible panes with the primary axis before applying constraints. Defaults to true. */
	readonly proportionalLayout?: boolean;
	/** Projects stored split weights onto the viewport without saving constrained sizes. */
	readonly preserveSplitWeights?: boolean;
	/** Optional Sash presentation shared by separators created for this view. */
	readonly sashPresentation?: SashPresentation;
	readonly styles?: ISplitViewStyles;
	/** Whether a snap view at the leading outer edge can be restored by its sash. */
	readonly startSnappingEnabled?: boolean;
	/** Whether a snap view at the trailing outer edge can be restored by its sash. */
	readonly endSnappingEnabled?: boolean;
}

/**
 * A view hosted by SplitView.
 *
 * Constraints and layout use the SplitView's primary axis. Implementations
 * receive their position on that axis and the available orthogonal size.
 */
export interface IView {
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
	readonly onDidChange?: Event<number | undefined>;
	layout(size: number, offset: number, orthogonalSize: number): void;
	setVisible?(visible: boolean): void;
}

/** Controls the initial placement of a newly added SplitView view. */
export type Sizing =
	| number
	| { readonly type: 'distribute'; }
	| { readonly type: 'split'; readonly index: number; }
	| { readonly type: 'invisible'; readonly cachedVisibleSize: number; };

interface Pane {
	readonly view: Pick<IView, 'element' | 'layout' | 'paneOverflow'>;
	container?: HTMLDivElement;
	index: number;
	visible: boolean;
}

interface ViewItem extends Pane {
	readonly view: IView;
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
export class SplitView extends Disposable {
	readonly element: HTMLDivElement;
	private readonly items: ViewItem[] = [];
	private readonly views = new Set<IView>();
	private readonly sashItems = this._register(new DisposableMap<number, SashItem>());
	private readonly mounted = new Map<number, Pane>();
	private renderRange?: RenderRange;
	private sashStates: (SashState | undefined)[] = [];
	private readonly geometryAnimations: Animation[] = [];
	private readonly _onDidChangeViewSizes = this._register(new Emitter<void>());
	private readonly _onDidSashChange = this._register(new Emitter<number>());
	private readonly _onDidSashChangePreferredSize = this._register(new Emitter<number>());
	private readonly _onDidSashReset = this._register(new Emitter<number>());
	private size = 0;
	private orthogonalSize = 0;
	private didLayout = false;
	private distributeOnLayout = true;
	private _startSnappingEnabled: boolean;
	private _endSnappingEnabled: boolean;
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
		private readonly options: ISplitViewOptions = {},
	) {
		super();
		const orientation = options.orientation ?? Orientation.VERTICAL;
		this.orientation = orientation;
		this._register(toDisposable(() => this.cancelGeometryAnimations()));
		this._sashPresentation = options.sashPresentation;
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		this.element = element;
		this._register(toDisposable(() => element.remove()));
		element.className = `ash-split-view ash-split-view-${orientation === Orientation.HORIZONTAL ? 'horizontal' : 'vertical'}`;
		if (options.styles?.separatorBorder) {
			element.classList.add('ash-split-view-separator-border');
			element.style.setProperty('--ash-split-view-separator-border', options.styles.separatorBorder);
		}
		container.append(element);
		this._startSnappingEnabled = options.startSnappingEnabled ?? true;
		this._endSnappingEnabled = options.endSnappingEnabled ?? true;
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
	}

	get sashPresentation(): SashPresentation {
		return this._sashPresentation;
	}

	set sashPresentation(presentation: SashPresentation) {
		this._sashPresentation = presentation;
		for (const [, item] of this.sashItems) item.sash.presentation = presentation;
	}

	get viewCount(): number {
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
		for (const [, item] of this.sashItems) item.sash.orthogonalStartSash = sash;
	}

	get orthogonalEndSash(): Sash | undefined {
		return this._orthogonalEndSash;
	}

	set orthogonalEndSash(sash: Sash | undefined) {
		this._orthogonalEndSash = sash;
		for (const [, item] of this.sashItems) item.sash.orthogonalEndSash = sash;
	}

	/** In windowed mode only mounted boundaries have a Sash. */
	getSash(boundaryIndex: number): Sash | undefined {
		return this.sashItems.get(boundaryIndex)?.sash;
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
		view: IView,
		sizing: Sizing = { type: 'distribute' },
		index = this.items.length,
	): void {
		this.insertView(view, sizing, index);
		this.rebuildSashes();
		if (this.didLayout) this.render();
	}

	/** Append a group of panes with a single sash rebuild and layout pass. */
	addViews(views: readonly { view: IView; sizing: Sizing; }[]): void {
		if (!views.length) return;
		try {
			for (const { view, sizing } of views) this.insertView(view, sizing, this.items.length);
		} finally {
			this.rebuildSashes();
			if (this.didLayout) this.render();
		}
	}

	private insertView(view: IView, sizing: Sizing, index: number): void {
		if (this.options.independentLayout) throw new Error('The external SplitView layout owns its views');
		if (this.views.has(view)) {
			throw new Error('SplitView cannot contain the same view twice');
		}
		if (!Number.isInteger(index) || index < 0 || index > this.items.length) {
			throw new RangeError(`SplitView view index is out of range: ${index}`);
		}
		validateViewConstraints(view);
		const resolved = this.resolveSizing(sizing);
		const item: ViewItem = {
			view,
			index,
			offset: 0,
			size: resolved.visible ? clamp(
				resolved.size,
				view.minimumSize,
				view.maximumSize,
			) : 0,
			weight: resolved.size,
			preferredSize: view.preserveSize ? resolved.size : undefined,
			visible: resolved.visible,
			cachedVisibleSize: resolved.visible ? undefined : resolved.size,
			changeListener: undefined,
		};
		this.items.splice(index, 0, item);
		this.views.add(view);
		if (!this.options.getRenderRange) this.mountPane(item, this.element.children[index] ?? null);
		view.setVisible?.(item.visible);
		if (view.onDidChange) {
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
		}
	}

	removeView(index: number): IView {
		const item = this.item(index);
		this.items.splice(index, 1);
		this.views.delete(item.view);
		this.mounted.delete(index);
		item.changeListener?.dispose();
		item.container?.remove();
		if (this.didLayout) {
			this.restorePreferredSizes();
			this.fitToSize();
		}
		this.rebuildSashes();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
		return item.view;
	}

	moveView(from: number, to: number): void {
		const item = this.item(from);
		this.item(to);
		if (from === to) return;
		const focused = this.element.ownerDocument.activeElement;
		this.items.splice(from, 1);
		this.items.splice(to, 0, item);
		if (item.container) {
			let next = this.items[to + 1]?.container;
			if (!next && this.options.getRenderRange) {
				for (let i = to + 2; i < this.items.length && !next; i++) next = this.items[i]!.container;
			}
			this.element.insertBefore(item.container, next ?? null);
			if (focused && item.container.contains(focused)) (focused as HTMLElement).focus();
		}
		this.rebuildSashes();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
	}

	layout(size: number, orthogonalSize: number): void {
		assertNonNegativeFinite(size, 'size');
		assertNonNegativeFinite(orthogonalSize, 'orthogonal size');
		if (this.options.independentLayout) {
			this.size = size;
			this.orthogonalSize = orthogonalSize;
			this.didLayout = true;
			this.renderWindow(this.options.getRenderRange?.(true) ?? { start: 0, end: this.viewCount }, true);
			return;
		}
		if (this.options.preserveSplitWeights) {
			const visible = this.visibleItems();
			const total = visible.reduce((sum, item) => sum + item.weight, 0);
			if (total > 0) {
				for (const item of visible) item.size = size * (item.weight / total);
			}
		} else if ((this.options.proportionalLayout ?? true) && this.size > 0 && size !== this.size) {
			const scale = size / this.size;
			for (const item of this.visibleItems()) item.size *= scale;
		}
		this.size = size;
		this.orthogonalSize = orthogonalSize;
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
		if (this.options.independentLayout) return index >= 0 && index < this.viewCount;
		return this.item(index).visible;
	}

	setViewVisible(index: number, visible: boolean): void {
		const item = this.item(index);
		if (item.visible === visible) return;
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
		const flexible: ViewItem[] = [];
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
		sizing: Sizing,
	): { readonly size: number; readonly visible: boolean; } {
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
			return { size: target.size / 2, visible: true };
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

	private fitToSize(protectedItem?: ViewItem, preferTrailing = false): void {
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
		const animated = this.element.classList.contains('animated') && !isReducedMotion(this.element) && typeof this.element.animate === 'function';
		const axis = this.orientation === Orientation.HORIZONTAL ? 'left' : 'top';
		const extent = this.orientation === Orientation.HORIZONTAL ? 'width' : 'height';
		const nodes = animated ? [...this.items.filter(item => item.visible && item.container).map(item => item.container!), ...Array.from(this.sashItems, ([, item]) => item.sash.element)] : [];
		const interrupted = animated && this.geometryAnimations.some(animation =>
			animation.playState === 'running' || animation.playState === 'paused',
		);
		// Settled boundaries already have exact inline allocations. Only an interruption
		// needs the painted position before cancelling its animation; avoid flushing layout otherwise.
		const origin = interrupted ? this.element.getBoundingClientRect()[axis] : 0;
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
			if (node.parentElement !== this.element) continue;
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
		const container = h(this.element.ownerDocument, 'div');
		container.className = 'ash-split-view-pane';
		container.classList.toggle('ash-split-view-pane-overflow-visible', item.view.paneOverflow === 'visible');
		container.hidden = !item.visible;
		container.append(item.view.element);
		this.element.insertBefore(container, next);
		item.container = container;
		if (this.renderRange) this.mounted.set(item.index, item);
	}

	private layoutPane(item: Pane): void {
		const { index, container } = item;
		if (!container || !item.visible) return;
		const offset = this.getViewOffset(index);
		const size = this.getViewSize(index);
		if (this.options.styles?.separatorBorder) {
			container.classList.toggle('ash-split-view-pane-with-separator', offset > 0 && size > 0);
		}
		const horizontal = this.orientation === Orientation.HORIZONTAL;
		container.style.left = horizontal ? `${offset}px` : '0px';
		container.style.top = horizontal ? '0px' : `${offset}px`;
		container.style.width = `${horizontal ? size : this.orthogonalSize}px`;
		container.style.height = `${horizontal ? this.orthogonalSize : size}px`;
		item.view.layout(size, offset, this.orthogonalSize);
	}

	/** Update mounted views after scrolling without remeasuring the split. */
	refreshRenderRange(): void {
		if (this.didLayout && this.options.getRenderRange) this.renderWindow(this.options.getRenderRange(false), false);
	}

	private renderWindow(range: RenderRange, resized: boolean): void {
		const start = clamp(range.start, 0, this.viewCount);
		const end = clamp(range.end, start, this.viewCount);
		if (!resized && this.renderRange?.start === start && this.renderRange.end === end) return;
		this.renderRange = { start, end };
		this.releaseOutsideRange(this.renderRange, this.element.ownerDocument.activeElement);

		// Insert only new panes, in index order, leaving focused DOM in place.
		let next: Element | null = this.element.children[this.mounted.size] ?? null;
		for (const item of this.mounted.values()) {
			if (item.index >= end) next = item.container!;
			if (resized) this.layoutPane(item);
		}
		for (let index = end - 1; index >= start; index--) {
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

	private releaseOutsideRange({ start, end }: RenderRange, focused: Node | null): void {
		for (const [index, item] of this.mounted) {
			if ((index >= start && index < end) || (index < this.viewCount && item.container!.contains(focused))) continue;
			this.mounted.delete(index);
			item.container!.remove();
			item.container = undefined;
		}
		for (const [index, item] of this.sashItems) {
			if ((index >= start && index < end) || (index < this.viewCount && (item.active || item.sash.element.contains(focused)))) continue;
			this.sashItems.deleteAndDispose(index);
		}
	}

	private rebuildSashes(): void {
		this.sashItems.clearAndDisposeAll();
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
			this.element,
			this.orientation === Orientation.HORIZONTAL
				? { getVerticalSashLeft: position, getVerticalSashTop: () => 0, getVerticalSashHeight: () => this.orthogonalSize }
				: { getHorizontalSashTop: position, getHorizontalSashLeft: () => 0, getHorizontalSashWidth: () => this.orthogonalSize },
			{ orientation: this.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL, presentation: this._sashPresentation },
		);
		sash.orthogonalStartSash = this._orthogonalStartSash;
		sash.orthogonalEndSash = this._orthogonalEndSash;
		const item = this.sashItems.set(boundaryIndex, new SashItem(sash));
		item.add(sash.onDidStart(() => {
			item.active = true;
			this.element.classList.remove('animated');
			this.cancelGeometryAnimations();
		}));
		if (layout) {
			this.bindIndependentSash(item, boundaryIndex, layout);
		} else {
			this.bindSplitSash(item, boundaryIndex);
		}
		item.add(sash.onDidEnd(() => {
			item.active = false;
			if (this.renderRange) this.releaseOutsideRange(this.renderRange, this.element.ownerDocument.activeElement);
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
			altKey: event.altKey,
			startSnappingEnabled: this.startSnappingEnabled,
			endSnappingEnabled: this.endSnappingEnabled,
		});
		const visibilityChanges: Array<{ readonly item: ViewItem; readonly visible: boolean; }> = [];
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
		const { start, end } = this.renderRange ?? { start: 0, end: this.viewCount };
		const boundaryCount = this.options.independentLayout ? this.viewCount : this.viewCount - 1;
		// A handle belongs to the pane on its leading side. Focus and pointer
		// capture can keep a handle outside the current window.
		let following: HTMLElement | undefined;
		let followingIndex = this.viewCount;
		for (const [index, { sash }] of this.sashItems) {
			if (index >= end && index < followingIndex) {
				following = sash.element;
				followingIndex = index;
			}
		}
		for (let index = Math.min(end, boundaryCount) - 1; index >= start; index--) {
			if (!this.options.independentLayout && this.sashStates[index] === undefined) continue;
			let sash = this.getSash(index);
			if (!sash) {
				sash = this.addSash(index);
				if (following) this.element.insertBefore(sash.element, following);
				if (!resized) this.layoutSash(index, sash);
			}
			following = sash.element;
		}
		if (resized) {
			for (const [index, { sash }] of this.sashItems) this.layoutSash(index, sash);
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

	private visibleItems(): ViewItem[] {
		return this.items.filter((item) => item.visible);
	}

	private findResizableItem(startIndex: number, direction: -1 | 1): ViewItem | undefined {
		for (let index = startIndex; index >= 0 && index < this.items.length; index += direction) {
			const item = this.items[index];
			if (item?.visible && isResizable(item)) return item;
		}
		return undefined;
	}

	private indexOf(view: IView): number {
		const index = this.items.findIndex((item) => item.view === view);
		if (index < 0) throw new Error('SplitView view is not registered');
		return index;
	}

	private item(index: number): ViewItem {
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

function validateViewConstraints(view: IView): void {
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
		this.resizable ||= flexible || !!view.snap || !!view.onDidChange;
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

import './splitview.css';
import { Emitter, type Event } from '../../../common/event.js';
import { type IDisposable, Disposable, DisposableStore, toDisposable } from '../../../common/lifecycle.js';
import { clamp, isFiniteNumber } from '../../../common/numbers.js';
import { Orientation, Sash, SashState, type SashPresentation } from '../sash/sash.js';
import { h } from '../../dom.js';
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

export interface ISplitViewOptions {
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

interface ViewItem {
	readonly view: IView;
	readonly container: HTMLDivElement;
	size: number;
	weight: number;
	preferredSize: number | undefined;
	visible: boolean;
	cachedVisibleSize: number | undefined;
	changeListener: IDisposable | undefined;
}

interface SashItem {
	readonly sash: Sash;
	readonly boundaryIndex: number;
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
	private readonly sashes = this._register(new DisposableStore());
	private readonly sashItems: SashItem[] = [];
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
		this._register(toDisposable(() => {
			for (const item of this.items) item.changeListener?.dispose();
			this.items.length = 0;
		}));
	}

	get sashPresentation(): SashPresentation {
		return this._sashPresentation;
	}

	set sashPresentation(presentation: SashPresentation) {
		this._sashPresentation = presentation;
		for (const item of this.sashItems) item.sash.presentation = presentation;
	}

	get viewCount(): number {
		return this.items.length;
	}

	get startSnappingEnabled(): boolean {
		return this._startSnappingEnabled;
	}

	set startSnappingEnabled(enabled: boolean) {
		if (this._startSnappingEnabled === enabled) return;
		this._startSnappingEnabled = enabled;
		this.positionSashes();
	}

	get endSnappingEnabled(): boolean {
		return this._endSnappingEnabled;
	}

	set endSnappingEnabled(enabled: boolean) {
		if (this._endSnappingEnabled === enabled) return;
		this._endSnappingEnabled = enabled;
		this.positionSashes();
	}

	get orthogonalStartSash(): Sash | undefined {
		return this._orthogonalStartSash;
	}

	set orthogonalStartSash(sash: Sash | undefined) {
		this._orthogonalStartSash = sash;
		for (const item of this.sashItems) item.sash.orthogonalStartSash = sash;
	}

	get orthogonalEndSash(): Sash | undefined {
		return this._orthogonalEndSash;
	}

	set orthogonalEndSash(sash: Sash | undefined) {
		this._orthogonalEndSash = sash;
		for (const item of this.sashItems) item.sash.orthogonalEndSash = sash;
	}

	getSash(boundaryIndex: number): Sash | undefined {
		return this.sashItems.find((item) => item.boundaryIndex === boundaryIndex)?.sash;
	}

	get minimumSize(): number {
		return this.visibleItems().reduce(
			(total, item) => total + item.view.minimumSize,
			0,
		);
	}

	get maximumSize(): number {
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
		if (this.items.some((item) => item.view === view)) {
			throw new Error('SplitView cannot contain the same view twice');
		}
		if (!Number.isInteger(index) || index < 0 || index > this.items.length) {
			throw new RangeError(`SplitView view index is out of range: ${index}`);
		}
		validateViewConstraints(view);
		const resolved = this.resolveSizing(sizing);
		const container = h(this.element.ownerDocument, 'div');
		container.className = 'ash-split-view-pane';
		container.classList.toggle('ash-split-view-pane-overflow-visible', view.paneOverflow === 'visible');
		container.append(view.element);
		const item: ViewItem = {
			view,
			container,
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
		const next = this.element.children[index];
		this.element.insertBefore(container, next ?? null);
		container.hidden = !item.visible;
		view.setVisible?.(item.visible);
		if (view.onDidChange) {
			item.changeListener = view.onDidChange((preferredSize) => {
				validateViewConstraints(view);
				this.ensureSashes();
				if (!this.didLayout && preferredSize === undefined) return;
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
		this.rebuildSashes();
		if (this.didLayout) this.render();
	}

	removeView(index: number): IView {
		const item = this.item(index);
		this.items.splice(index, 1);
		item.changeListener?.dispose();
		item.container.remove();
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
		const next = this.items[to + 1]?.container;
		this.element.insertBefore(item.container, next ?? null);
		if (focused && item.container.contains(focused)) (focused as HTMLElement).focus();
		this.rebuildSashes();
		if (this.didLayout) this.render();
		this._onDidChangeViewSizes.fire();
	}

	layout(size: number, orthogonalSize: number): void {
		assertNonNegativeFinite(size, 'size');
		assertNonNegativeFinite(orthogonalSize, 'orthogonal size');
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
		return this.item(index).size;
	}

	/** Size to use when saving or rearranging the split. */
	getViewLayoutSize(index: number): number {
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
		return this.item(index).cachedVisibleSize;
	}

	isViewVisible(index: number): boolean {
		return this.item(index).visible;
	}

	setViewVisible(index: number, visible: boolean): void {
		const item = this.item(index);
		if (item.visible === visible) return;
		const size = visible ? item.preferredSize ?? item.cachedVisibleSize ?? item.view.minimumSize : 0;
		item.cachedVisibleSize = visible ? undefined : item.size;
		item.size = visible ? clamp(size, item.view.minimumSize, item.view.maximumSize) : 0;
		item.visible = visible;
		item.container.hidden = !visible;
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
		this.restorePreferredSizes();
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
	 * Resets the nearest resizable views around one sash to an even split.
	 * Unrelated views retain their current sizes.
	 */
	resetSash(boundaryIndex: number, leadingSize?: number): void {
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
		const nodes = animated ? [...this.items.filter(item => item.visible).map(item => item.container), ...this.sashItems.map(item => item.sash.element)] : [];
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
		let offset = 0;
		for (const item of this.items) {
			if (!item.visible) continue;
			const primarySize = Math.max(0, item.size);
			if (this.options.styles?.separatorBorder) {
				// A retained pane may be visible with no allocation on the split axis.
				item.container.classList.toggle('ash-split-view-pane-with-separator', offset > 0 && primarySize > 0);
			}
			if (this.orientation === Orientation.HORIZONTAL) {
				item.container.style.left = `${offset}px`;
				item.container.style.top = '0px';
				item.container.style.width = `${primarySize}px`;
				item.container.style.height = `${this.orthogonalSize}px`;
			} else {
				item.container.style.left = '0px';
				item.container.style.top = `${offset}px`;
				item.container.style.width = `${this.orthogonalSize}px`;
				item.container.style.height = `${primarySize}px`;
			}
			item.view.layout(primarySize, offset, this.orthogonalSize);
			offset += primarySize;
		}
		this.positionSashes();
		if (!animated) { return; }
		for (const [index, node] of nodes.entries()) {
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

	private rebuildSashes(): void {
		this.sashes.clear();
		this.sashItems.length = 0;
		this.ensureSashes();
		this.positionSashes();
	}

	private ensureSashes(): void {
		// Constraint changes disable existing boundaries; only topology changes replace their resources.
		for (let boundaryIndex = 0; boundaryIndex < this.items.length - 1; boundaryIndex += 1) {
			if (!this.getSash(boundaryIndex) && this.canHaveSashAtBoundary(boundaryIndex)) {
				this.addSash(boundaryIndex);
			}
		}
	}

	private addSash(boundaryIndex: number): void {
		const position = (): number => this.items.slice(0, boundaryIndex + 1).reduce((sum, item) => sum + (item.visible ? item.size : 0), 0);
		const sash = this.sashes.add(new Sash(
			this.element,
			this.orientation === Orientation.HORIZONTAL
				? { getVerticalSashLeft: position, getVerticalSashTop: () => 0, getVerticalSashHeight: () => this.orthogonalSize }
				: { getHorizontalSashTop: position, getHorizontalSashLeft: () => 0, getHorizontalSashWidth: () => this.orthogonalSize },
			{ orientation: this.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL, presentation: this._sashPresentation },
		));
		sash.orthogonalStartSash = this._orthogonalStartSash;
		sash.orthogonalEndSash = this._orthogonalEndSash;
		this.sashItems.push({ sash, boundaryIndex });
		let dragState: SashDragState | undefined;
		this.sashes.add(sash.onDidStart(() => {
			this.element.classList.remove('animated');
			this.cancelGeometryAnimations();
			const initialItems = this.getResizeItems();
			dragState = { initialItems, snapshot: initialItems, baseline: 0, altKey: undefined, resized: false };
		}));
		this.sashes.add(sash.onDidChange((event) => {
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
		this.sashes.add(sash.onDidEnd(() => {
			const state = dragState;
			dragState = undefined;
			if (state?.resized) this.saveSashPreferredSizes(state.initialItems);
			this.saveSplitWeights();
			this._onDidSashChange.fire(boundaryIndex);
		}));
		this.sashes.add(sash.onDidReset(() => this.handleSashReset(boundaryIndex)));
		this.sashItems.sort((left, right) => left.boundaryIndex - right.boundaryIndex);
		const index = this.sashItems.findIndex(item => item.sash === sash);
		this.element.insertBefore(sash.element, this.sashItems[index + 1]?.sash.element ?? null);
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
				item.container.hidden = !resized.visible;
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

	private canHaveSashAtBoundary(boundaryIndex: number): boolean {
		const canResize = (item: ViewItem) => isResizable(item) || item.view.snap === true || item.view.onDidChange !== undefined;
		return this.items.slice(0, boundaryIndex + 1).some(canResize) && this.items.slice(boundaryIndex + 1).some(canResize);
	}

	private positionSashes(): void {
		const resizeItems = this.getResizeItems();
		let lastEnabledBoundary: number | undefined;
		for (const { sash, boundaryIndex: previousIndex } of this.sashItems) {
			sash.layout();
			const previous = this.items[previousIndex];
			const next = this.items[previousIndex + 1];
			// Hidden non-snapping views leave equivalent sashes at the same position.
			// Keep the leading handle so it remains reachable by pointer and keyboard.
			const overlapsEnabledBoundary = lastEnabledBoundary !== undefined && previous && !previous.visible
				&& resizeItems.slice(lastEnabledBoundary + 1, previousIndex + 1).every(item => !item.visible && !item.snap);
			sash.state = overlapsEnabledBoundary
				? SashState.Disabled
				: getSashState(resizeItems, previousIndex, this.startSnappingEnabled, this.endSnappingEnabled);
			if (sash.state !== SashState.Disabled) lastEnabledBoundary = previousIndex;
			if (previous && next && previous.visible && next.visible) {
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

function getSashState(items: readonly SplitViewResizeItem[], boundaryIndex: number, startSnappingEnabled: boolean, endSnappingEnabled: boolean): SashState {
	const adjacentBefore = items[boundaryIndex];
	const adjacentAfter = items[boundaryIndex + 1];
	if (!adjacentBefore || !adjacentAfter || !adjacentBefore.visible && !adjacentAfter.visible) {
		return SashState.Disabled;
	}
	const collapsesBefore = hasCapacity(items, 0, boundaryIndex + 1, 'collapse');
	const expandsBefore = hasCapacity(items, 0, boundaryIndex + 1, 'expand');
	const collapsesAfter = hasCapacity(items, boundaryIndex + 1, items.length, 'collapse');
	const expandsAfter = hasCapacity(items, boundaryIndex + 1, items.length, 'expand');
	const atMinimum = !(collapsesBefore && expandsAfter);
	const atMaximum = !(expandsBefore && collapsesAfter);
	if (!atMinimum && !atMaximum) return SashState.Enabled;
	if (atMinimum && !atMaximum) return SashState.AtMinimum;
	if (!atMinimum && atMaximum) return SashState.AtMaximum;

	const beforeIndexes = indexesBefore(boundaryIndex);
	const afterIndexes = indexesAfter(boundaryIndex, items.length);
	const snapBefore = findFirstSnapIndex(items, beforeIndexes);
	const snapAfter = findFirstSnapIndex(items, afterIndexes);
	const position = items.slice(0, boundaryIndex + 1).reduce((total, item) => total + item.size, 0);
	const contentSize = items.reduce((total, item) => total + item.size, 0);
	if (snapBefore !== undefined && !items[snapBefore]!.visible && collapsesAfter && (position > 0 || startSnappingEnabled)) {
		return SashState.AtMinimum;
	}
	if (snapAfter !== undefined && !items[snapAfter]!.visible && collapsesBefore && (position < contentSize || endSnappingEnabled)) {
		return SashState.AtMaximum;
	}
	return SashState.Disabled;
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

function hasCapacity(items: readonly SplitViewResizeItem[], start: number, end: number, direction: 'collapse' | 'expand'): boolean {
	return items.slice(start, end).some((item) => direction === 'collapse' ? item.size > effectiveMinimum(item) : effectiveMaximum(item) > item.size);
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

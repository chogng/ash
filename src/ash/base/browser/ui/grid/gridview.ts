import './gridview.css';
import { h, type IDimension } from '../../dom.js';
import { type IPositionedRectangle } from '../../geometry.js';
import { isFiniteNumber } from '../../../common/numbers.js';
import { Emitter, Event } from '../../../common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../common/lifecycle.js';
import { type Sash, type SashPresentation, type IBoundarySashes } from '../sash/sash.js';
import { type IView as ISplitView, SplitView, LayoutPriority, Orientation, type ISplitViewStyles, type Sizing } from '../splitview/splitview.js';

export { Orientation, LayoutPriority, Sizing } from '../splitview/splitview.js';

/** A leaf hosted by a GridView. */
export interface IViewSize extends IDimension { }
export interface IGridViewStyles extends ISplitViewStyles { }

export interface IView {
	readonly pathIndependentLayout?: boolean;
	readonly element: HTMLElement;
	readonly minimumWidth: number;
	readonly maximumWidth: number;
	readonly minimumHeight: number;
	readonly maximumHeight: number;
	readonly proportionalLayout?: boolean;
	/** Views with higher priority absorb layout size changes first. May depend on the current composition. */
	readonly priority?: LayoutPriority;
	/** Whether the view can snap closed along its primary Grid axis. */
	readonly snap?: boolean;
	readonly onDidChange: Event<IViewSize | undefined>;
	layout(width: number, height: number, top: number, left: number): void;
	setVisible?(visible: boolean): void;
	/** Receives Grid-owned separators when this view is attached or its boundaries change; cleared on detach. */
	setBoundarySashes?(sashes: IBoundarySashes): void;
}

export interface ISerializableView extends IView {
	toJSON(): object;
}

export interface IViewDeserializer<TView extends ISerializableView> {
	fromJSON(data: unknown): TView;
}

export type GridLocation = number[];

export interface Box extends IPositionedRectangle { }

export interface GridLeafNode {
	readonly view: IView;
	readonly box: Box;
	readonly weight?: number;
	readonly cachedVisibleSize: number | undefined;
	readonly maximized: boolean;
}

export interface GridBranchNode {
	readonly children: GridNode[];
	readonly box: Box;
	readonly weight?: number;
}

export type GridNode = GridLeafNode | GridBranchNode;

export interface ISerializedLeafNode {
	type: 'leaf';
	data: unknown;
	size: number;
	visible?: boolean;
	maximized?: boolean;
}

export interface ISerializedBranchNode {
	type: 'branch';
	data: ISerializedNode[];
	size: number;
	visible?: boolean;
}

export type ISerializedNode = ISerializedLeafNode | ISerializedBranchNode;

export interface ISerializedGridView extends IViewSize {
	root: ISerializedNode;
	orientation: Orientation;
}

export function isGridBranchNode(node: GridNode): node is GridBranchNode {
	return 'children' in node;
}

export interface IGridViewOptions {
	/** Editor groups scale with the viewport. Shells can opt into priority-based allocation. */
	readonly proportionalLayout?: boolean;
	readonly document?: Document;
	/** Optional presentation applied to every Grid-owned Sash. */
	readonly sashPresentation?: SashPresentation;
	/** Border applied to every SplitView boundary in the Grid. */
	readonly styles?: IGridViewStyles;
	/** Whether hidden snap views remain recoverable from an outer Grid edge. Defaults to false. */
	readonly edgeSnapping?: boolean;
	/** Preserve split weights across viewport constraints and serialize those weights. */
	readonly preserveSplitWeights?: boolean;
	/** Coalesce pointer moves for the sashes in each branch. */
	readonly coalescePointerMoves?: boolean;
}

interface BoundarySashes {
	readonly start?: Sash;
	readonly end?: Sash;
	readonly orthogonalStart?: Sash;
	readonly orthogonalEnd?: Sash;
}

interface ParentLink {
	readonly branch: BranchNode;
	readonly index: number;
}

abstract class LayoutNode extends Disposable {
	constructor(readonly initialSize: number) { super(); }

	abstract get proportionalLayout(): boolean;

	abstract readonly element: HTMLElement;
	parent: ParentLink | undefined;
	width = 0;
	height = 0;
	top = 0;
	left = 0;
	get priority(): LayoutPriority { return LayoutPriority.Normal; }

	abstract get minimumWidth(): number;
	abstract get maximumWidth(): number;
	abstract get minimumHeight(): number;
	abstract get maximumHeight(): number;
	abstract isVisible(): boolean;
	abstract setDisplayed(visible: boolean): void;
	abstract layout(width: number, height: number, top: number, left: number): void;
	setBoundarySashes(_sashes: BoundarySashes): void { }
	setEdgeSnapping(_enabled: boolean): void { }
	setSashPresentation(_presentation: SashPresentation): void { }
}

class LeafNode extends LayoutNode {
	private didLayout = false;
	private layoutConstraints: readonly number[] | undefined;

	constructor(
		readonly view: IView,
		public visible: boolean,
		initialSize: number,
		private readonly canNotifyVisibility: () => boolean,
		refresh: (size?: IViewSize) => void,
	) {
		super(initialSize);
		this._register(view.onDidChange(refresh));
		this._register(toDisposable(() => view.setBoundarySashes?.({})));
	}

	linkedWidth?: LeafNode;
	linkedHeight?: LeafNode;
	override get priority(): LayoutPriority { return this.view.priority ?? LayoutPriority.Normal; }
	get proportionalLayout(): boolean { return this.view.proportionalLayout ?? true; }
	get element(): HTMLElement { return this.view.element; }
	get minimumWidth(): number { return this.linkedWidth ? Math.max(this.view.minimumWidth, this.linkedWidth.view.minimumWidth) : this.view.minimumWidth; }
	get maximumWidth(): number { return this.linkedWidth ? Math.min(this.view.maximumWidth, this.linkedWidth.view.maximumWidth) : this.view.maximumWidth; }
	get minimumHeight(): number { return this.linkedHeight ? Math.max(this.view.minimumHeight, this.linkedHeight.view.minimumHeight) : this.view.minimumHeight; }
	get maximumHeight(): number { return this.linkedHeight ? Math.min(this.view.maximumHeight, this.linkedHeight.view.maximumHeight) : this.view.maximumHeight; }
	isVisible(): boolean { return this.visible; }

	override setBoundarySashes(sashes: BoundarySashes): void {
		// Branches rotate relative axes at each level. Leaves expose physical edges to their consumers.
		this.view.setBoundarySashes?.(this.parent?.branch.orientation === Orientation.HORIZONTAL ? {
			top: sashes.start, right: sashes.orthogonalEnd, bottom: sashes.end, left: sashes.orthogonalStart,
		} : {
			top: sashes.orthogonalStart, right: sashes.end, bottom: sashes.orthogonalEnd, left: sashes.start,
		});
	}

	setDisplayed(visible: boolean): void {
		this.invalidateLayout();
		this.element.hidden = !visible;
		if (this.canNotifyVisibility()) this.view.setVisible?.(visible);
	}

	layout(width: number, height: number, top: number, left: number): void {
		// Frame insets can change a view's constraints while its outer box stays put.
		const constraints = [this.minimumWidth, this.maximumWidth, this.minimumHeight, this.maximumHeight];
		if (this.didLayout && this.width === width && this.height === height && this.top === top && this.left === left
			&& constraints.every((value, index) => value === this.layoutConstraints?.[index])) {
			return;
		}
		this.didLayout = true;
		this.layoutConstraints = constraints;
		this.width = width;
		this.height = height;
		this.top = top;
		this.left = left;
		this.view.layout(width, height, top, left);
	}

	invalidateLayout(): void {
		this.didLayout = false;
	}
}

export interface INodeDescriptor {
	node: BranchNode | LeafNode;
	visible?: boolean;
}

class BranchNode extends LayoutNode {
	readonly children: LayoutNode[];
	readonly element: HTMLElement;
	readonly splitView: SplitView<number>;
	private boundarySashes: BoundarySashes = {};
	private edgeSnapping = false;

	constructor(
		readonly orientation: Orientation,
		initialSize: number,
		container: HTMLElement,
		options: IGridViewOptions,
		descriptors: INodeDescriptor[] = [],
	) {
		super(initialSize);
		this.children = descriptors.map(child => child.node);
		this.reindex();
		const views = descriptors.map(({ node, visible }) => ({
			view: new AxisView(node, orientation), size: node.initialSize, visible: visible ?? node.isVisible(),
		}));
		this.splitView = this._register(new SplitView<number>(container, {
			...options, orientation,
			descriptor: { views, size: views.reduce((sum, item) => item.visible ? sum + item.size : sum, 0) },
		}));
		this.element = this.splitView.el;
		this.updateBoundarySashes();
	}

	override get priority(): LayoutPriority {
		const priorities = this.children.map(child => child.priority);
		return priorities.includes(LayoutPriority.High) ? LayoutPriority.High : priorities.includes(LayoutPriority.Low) ? LayoutPriority.Low : LayoutPriority.Normal;
	}

	get proportionalLayout(): boolean { return this.children.every(child => child.proportionalLayout); }

	splice(index: number, count: number, children: readonly { node: LayoutNode; sizing: number | Sizing; }[]): void {
		this.children.splice(index, count, ...children.map(child => child.node));
		this.reindex();
		this.splitView.spliceViews(index, count, children.map(({ node, sizing }) => ({
			view: new AxisView(node, this.orientation),
			sizing: !node.isVisible() && typeof sizing === 'number' ? { type: 'invisible', cachedVisibleSize: sizing } : sizing,
		})));
		this.updateBoundarySashes();
	}

	move(from: number, to: number): void {
		const [node] = this.children.splice(from, 1);
		this.children.splice(to, 0, node!);
		this.reindex();
		this.splitView.moveView(from, to);
		this.updateBoundarySashes();
	}

	swap(from: number, to: number): void {
		[this.children[from], this.children[to]] = [this.children[to]!, this.children[from]!];
		this.reindex();
		this.splitView.swapViews(from, to);
		this.updateBoundarySashes();
	}

	private reindex(): void {
		for (const [index, child] of this.children.entries()) child.parent = { branch: this, index };
	}

	get minimumWidth(): number {
		return this.axisConstraint('minimumWidth', Math.max, 0);
	}

	get maximumWidth(): number {
		return this.axisConstraint('maximumWidth', Math.min, Number.POSITIVE_INFINITY);
	}

	get minimumHeight(): number {
		return this.axisConstraint('minimumHeight', Math.max, 0);
	}

	get maximumHeight(): number {
		return this.axisConstraint('maximumHeight', Math.min, Number.POSITIVE_INFINITY);
	}

	isVisible(): boolean {
		return this.children.some((child) => child.isVisible());
	}

	setDisplayed(visible: boolean): void {
		this.element.hidden = !visible;
	}

	layout(width: number, height: number, top: number, left: number): void {
		this.width = width;
		this.height = height;
		this.top = top;
		this.left = left;
		this.updateSplitViewEdgeSnappingEnablement();
		if (this.orientation === Orientation.HORIZONTAL) {
			this.splitView.layout(width, height);
		} else {
			this.splitView.layout(height, width);
		}
	}

	override setBoundarySashes(sashes: BoundarySashes): void {
		if (sameBoundarySashes(this.boundarySashes, sashes)) return;
		this.boundarySashes = sashes;
		this.splitView.orthogonalStartSash = sashes.orthogonalStart;
		this.splitView.orthogonalEndSash = sashes.orthogonalEnd;
		this.updateBoundarySashes();
	}

	override setEdgeSnapping(enabled: boolean): void {
		this.edgeSnapping = enabled;
		for (const child of this.children) child.setEdgeSnapping(enabled);
		this.updateSplitViewEdgeSnappingEnablement();
	}

	override setSashPresentation(presentation: SashPresentation): void {
		this.splitView.sashPresentation = presentation;
		for (const child of this.children) child.setSashPresentation(presentation);
	}

	private axisConstraint(
		property: 'minimumWidth' | 'maximumWidth' | 'minimumHeight' | 'maximumHeight',
		orthogonalReducer: (left: number, right: number) => number,
		orthogonalInitial: number,
	): number {
		const visible = this.children.filter((child) => child.isVisible());
		if (visible.length === 0) return 0;
		const isPrimary = this.orientation === Orientation.HORIZONTAL
			? property.endsWith('Width')
			: property.endsWith('Height');
		if (isPrimary) {
			return visible.reduce((total, child) => total + child[property], 0);
		}
		return visible.reduce(
			(result, child) => orthogonalReducer(result, child[property]),
			orthogonalInitial,
		);
	}

	private updateBoundarySashes(): void {
		const sashes = this.splitView.sashes;
		for (const [index, child] of this.children.entries()) {
			child.setBoundarySashes({
				start: this.boundarySashes.orthogonalStart,
				end: this.boundarySashes.orthogonalEnd,
				orthogonalStart: index === 0 ? this.boundarySashes.start : sashes[index - 1],
				orthogonalEnd: index === this.children.length - 1 ? this.boundarySashes.end : sashes[index],
			});
		}
	}

	tryLink2x2Sashes(links: DisposableStore): void {
		if (this.children.length !== 2) return;
		const [first, second] = this.children;
		if (!(first instanceof BranchNode) || !(second instanceof BranchNode)) return;
		if (first.orientation !== second.orientation || first.children.length !== 2 || second.children.length !== 2) return;
		if (first.splitView.getViewSize(0) !== second.splitView.getViewSize(0)) return;
		const firstSash = first.splitView.sashes[0];
		const secondSash = second.splitView.sashes[0];
		if (!firstSash || !secondSash) return;
		const [a, b] = first.children;
		const [c, d] = second.children;
		if (!(a instanceof LeafNode && b instanceof LeafNode && c instanceof LeafNode && d instanceof LeafNode)) return;
		if (![a, b, c, d].every(node => node.visible)) return;
		const [right, below] = first.orientation === Orientation.HORIZONTAL ? [b, c] : [c, b];
		const compatibleWidth = (x: LeafNode, y: LeafNode) => x.minimumWidth <= y.maximumWidth && y.minimumWidth <= x.maximumWidth;
		const compatibleHeight = (x: LeafNode, y: LeafNode) => x.minimumHeight <= y.maximumHeight && y.minimumHeight <= x.maximumHeight;
		if (!compatibleWidth(a, below) || !compatibleWidth(right, d) || !compatibleHeight(a, right) || !compatibleHeight(below, d)) return;
		// Matching edges must agree on both their minimum and maximum, even on a window resize.
		const link = (x: LeafNode, y: LeafNode, axis: 'linkedWidth' | 'linkedHeight') => {
			x[axis] = y;
			y[axis] = x;
		};
		link(a, below, 'linkedWidth');
		link(right, d, 'linkedWidth');
		link(a, right, 'linkedHeight');
		link(below, d, 'linkedHeight');
		firstSash.linkedSash = secondSash;
		secondSash.linkedSash = firstSash;
		links.add(toDisposable(() => {
			for (const node of [a, b, c, d]) node.linkedWidth = node.linkedHeight = undefined;
			if (firstSash.linkedSash === secondSash) firstSash.linkedSash = undefined;
			if (secondSash.linkedSash === firstSash) secondSash.linkedSash = undefined;
		}));
	}

	private updateSplitViewEdgeSnappingEnablement(): void {
		const root = this.rootNode();
		const offset = this.orientation === Orientation.HORIZONTAL ? this.left - root.left : this.top - root.top;
		const size = this.orientation === Orientation.HORIZONTAL ? this.width : this.height;
		const absoluteSize = this.orientation === Orientation.HORIZONTAL ? root.width : root.height;
		this.splitView.startSnappingEnabled = this.edgeSnapping || offset > 0;
		this.splitView.endSnappingEnabled = this.edgeSnapping || offset + size < absoluteSize;
	}

	private rootNode(): LayoutNode {
		let node: LayoutNode = this;
		while (node.parent) node = node.parent.branch;
		return node;
	}
}

class AxisView implements ISplitView<number> {
	readonly onDidChange = Event.None;
	constructor(
		readonly node: LayoutNode,
		readonly orientation: Orientation,
	) { }

	get element(): HTMLElement { return this.node.element; }
	get proportionalLayout(): boolean { return this.node.proportionalLayout; }
	get priority(): LayoutPriority {
		return this.node.priority;
	}
	get minimumSize(): number {
		return this.orientation === Orientation.HORIZONTAL
			? this.node.minimumWidth
			: this.node.minimumHeight;
	}
	get maximumSize(): number {
		return this.orientation === Orientation.HORIZONTAL
			? this.node.maximumWidth
			: this.node.maximumHeight;
	}
	get snap(): boolean {
		return this.node instanceof LeafNode && this.node.view.snap === true;
	}
	get paneOverflow(): 'hidden' | 'visible' {
		return this.node instanceof BranchNode ? 'visible' : 'hidden';
	}

	layout(size: number, offset: number, orthogonalSize = 0): void {
		const parent = this.node.parent?.branch;
		const parentTop = parent?.top ?? 0;
		const parentLeft = parent?.left ?? 0;
		if (this.orientation === Orientation.HORIZONTAL) {
			this.node.layout(size, orthogonalSize, parentTop, parentLeft + offset);
		} else {
			this.node.layout(orthogonalSize, size, parentTop + offset, parentLeft);
		}
	}

	setVisible(visible: boolean): void {
		if (this.node instanceof LeafNode) this.node.visible = visible;
		this.node.setDisplayed(visible);
	}
}

/**
 * Index-addressed two-dimensional layout engine.
 *
 * GridView owns the nested SplitView tree. Callers that identify leaves by
 * object identity should use Grid instead.
 */
export class GridView extends Disposable {
	readonly element: HTMLDivElement;
	private _sashPresentation: SashPresentation;
	private styles: ISplitViewStyles | undefined;
	private _boundarySashes: IBoundarySashes = {};
	private readonly nodes = this._register(new DisposableMap<LayoutNode, DisposableStore>());
	private readonly links = this._register(new DisposableStore());
	private readonly _onDidScroll = this._register(new Emitter<void>());
	readonly onDidScroll = this._onDidScroll.event;
	private readonly leaves = new Map<IView, LeafNode>();
	private readonly added = new Set<LeafNode>();
	private readonly _onDidChange = this._register(new Emitter<IViewSize | undefined>());
	private readonly _onDidSashChange = this._register(new Emitter<void>());
	private readonly _onDidSashReset = this._register(new Emitter<GridLocation>());
	private readonly _onWillChangeViewMaximized = this._register(new Emitter<boolean>());
	readonly onWillChangeViewMaximized = this._onWillChangeViewMaximized.event;
	private readonly _onDidChangeViewMaximized = this._register(new Emitter<boolean>());
	private maximized: { readonly view: IView; readonly restore: (() => void)[]; } | undefined;
	private root!: BranchNode;
	private layoutWidth = 0;
	private layoutHeight = 0;
	private layoutTop = 0;
	private layoutLeft = 0;
	private didLayout = false;
	private layingOut = false;
	private rebuilding = false;
	private _edgeSnapping: boolean;
	private readonly options: IGridViewOptions;

	readonly onDidChange: Event<IViewSize | undefined> = this._onDidChange.event;
	/** Ash extension: the current tree has completed a user sash resize. */
	readonly onDidSashChange: Event<void> = this._onDidSashChange.event;
	readonly onDidSashReset: Event<GridLocation> = this._onDidSashReset.event;
	readonly onDidChangeViewMaximized: Event<boolean> = this._onDidChangeViewMaximized.event;

	static deserialize<T extends ISerializableView>(json: ISerializedGridView, deserializer: IViewDeserializer<T>, options: IGridViewOptions = {}): GridView {
		// VS Code also accepts descriptors without an explicit root cross-axis size.
		if (json?.root && json.root.size === undefined) {
			json = { ...json, root: { ...json.root, size: json.orientation === Orientation.HORIZONTAL ? json.height : json.width } };
		}
		validateGrid(json);
		let owner = options.document;
		let maximized: IView | undefined;
		const seen = new Set<T>();
		const revive = (node: ISerializedNode): ISerializedNode => {
			if (node.type === 'branch') return { ...node, data: node.data.map(revive) };
			const view = deserializer.fromJSON(node.data);
			if (seen.has(view)) throw new Error('GridView cannot contain the same view twice');
			seen.add(view);
			validateViewConstraints(view);
			owner ??= view.element.ownerDocument;
			if (node.maximized) maximized = view;
			return { ...node, data: view };
		};
		const root = revive(json.root);
		const grid = new GridView({ ...options, document: owner });
		try {
			grid.rebuild({ ...json, root });
			if (maximized) {
				grid.maximized = {
					view: maximized, restore: [() => {
						for (const leaf of [...grid.leaves.values()].reverse()) grid.updateVisibility(leaf, true);
					}]
				};
			}
			return grid;
		} catch (error) {
			grid.dispose();
			throw error;
		}
	}

	constructor(options: IGridViewOptions = {}) {
		super();
		const ownerDocument = options.document ?? document;
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-grid ash-grid-view';
		this._sashPresentation = options.sashPresentation;
		this.styles = options.styles;
		this._edgeSnapping = options.edgeSnapping ?? false;
		this.options = options;
		this._register(toDisposable(() => this.element.remove()));
		this.root = this.createBranch(Orientation.VERTICAL, 0);
	}

	get orientation(): Orientation {
		return this.root.orientation;
	}

	set orientation(orientation: Orientation) {
		if (orientation === this.root.orientation) {
			return;
		}
		this.exitMaximizedView();
		const previousSize = this.orientation === Orientation.HORIZONTAL ? this.width : this.height;
		const nextSize = orientation === Orientation.HORIZONTAL ? this.width : this.height;
		const scale = previousSize > 0 && nextSize > 0 ? nextSize / previousSize : 1;
		// Rotating the root rotates every nested axis, including cached hidden sizes.
		const rotate = (node: ISerializedNode, factor: number): void => {
			node.size *= factor;
			if (node.type === 'branch') for (const child of node.data) rotate(child, 1 / factor);
		};
		const tree = this.snapshot();
		rotate(tree.root, 1 / scale);
		this.rebuild({ ...tree, orientation });
	}

	get width(): number { return this.root.width; }
	get height(): number { return this.root.height; }
	get minimumWidth(): number { return this.root.minimumWidth; }
	get maximumWidth(): number { return this.root.maximumWidth; }
	get minimumHeight(): number { return this.root.minimumHeight; }
	get maximumHeight(): number { return this.root.maximumHeight; }
	get edgeSnapping(): boolean { return this._edgeSnapping; }
	get sashPresentation(): SashPresentation { return this._sashPresentation; }

	get boundarySashes(): IBoundarySashes { return this._boundarySashes; }

	set boundarySashes(sashes: IBoundarySashes) {
		this._boundarySashes = sashes;
		this.root.setBoundarySashes(this.orientation === Orientation.HORIZONTAL
			? { start: sashes.left, end: sashes.right, orthogonalStart: sashes.top, orthogonalEnd: sashes.bottom }
			: { start: sashes.top, end: sashes.bottom, orthogonalStart: sashes.left, orthogonalEnd: sashes.right });
	}

	style(styles: ISplitViewStyles): void {
		this.styles = styles;
		for (const [node] of this.nodes) if (node instanceof BranchNode) node.splitView.style(styles);
	}

	set edgeSnapping(enabled: boolean) {
		if (this._edgeSnapping === enabled) return;
		this._edgeSnapping = enabled;
		this.root.setEdgeSnapping(enabled);
	}

	set sashPresentation(presentation: SashPresentation) {
		this._sashPresentation = presentation;
		this.root.setSashPresentation(presentation);
	}

	layout(width: number, height: number, top = 0, left = 0): void {
		assertDimension(width, 'width');
		assertDimension(height, 'height');
		this.layoutWidth = width;
		this.layoutHeight = height;
		this.layoutTop = top;
		this.layoutLeft = left;
		this.didLayout = true;
		this.layingOut = true;
		try {
			// Explicit layout also refreshes content insets and view constraints. Sash
			// updates retain the cached geometry so unaffected leaves do no content work.
			for (const leaf of this.leaves.values()) {
				leaf.invalidateLayout();
			}
			this.root.layout(width, height, top, left);
		} finally {
			this.layingOut = false;
		}
	}

	addView(view: IView, sizing: number | Sizing, location: GridLocation): void {
		this.exitMaximizedView();
		this.mutate(() => this.insertView(view, sizing, location));
	}

	private insertView(view: IView, sizing: number | Sizing, location: GridLocation): void {
		if (this.leaves.has(view)) throw new Error('GridView cannot contain the same view twice');
		validateViewConstraints(view);
		if (typeof sizing === 'number') assertDimension(sizing, 'added view size');
		else if (sizing.type === 'invisible') assertDimension(sizing.cachedVisibleSize, 'added view cached visible size');
		const [parentLocation, index] = splitLocation(location);
		const parent = this.node(parentLocation);
		assertInsertionIndex(index, parent instanceof BranchNode ? parent.children.length : 1);
		if (typeof sizing !== 'number' && sizing.type === 'auto') {
			sizing = parent instanceof BranchNode && parent.splitView.areViewsDistributed()
				? { type: 'distribute' } : { type: 'split', index: sizing.index };
		}
		if (parent instanceof BranchNode && typeof sizing !== 'number' && sizing.type === 'split') {
			assertChildIndex(sizing.index, parent.children.length);
		}
		const visible = typeof sizing === 'number' || sizing.type !== 'invisible';
		const leaf = this.createLeaf(view, initialViewSize(sizing, parent), visible);
		let branch: BranchNode;
		if (parent instanceof BranchNode) {
			branch = parent;
		} else {
			// Split one leaf in place, retaining its share of the outer split.
			const outer = parent.parent!;
			const size = outer.branch.splitView.getViewLayoutSize(outer.index);
			branch = this.createBranch(orthogonal(outer.branch.orientation), size);
			const length = (branch.orientation === Orientation.HORIZONTAL ? parent.width : parent.height) || size;
			branch.splice(0, 0, [{ node: parent, sizing: nodeSizing(parent, typeof sizing === 'number' ? Math.max(0, length - sizing) : length) }]);
			outer.branch.splice(outer.index, 1, [{ node: branch, sizing: size }]);
		}
		const request = !(parent instanceof BranchNode) && typeof sizing !== 'number' && sizing.type === 'split'
			? { type: 'split' as const, index: 0 } : sizing;
		branch.splice(index, 0, [{ node: leaf, sizing: request }]);
		if (typeof sizing === 'number') {
			branch.splitView.resizeView(index, sizing);
		} else if (sizing.type === 'distribute') {
			branch.splitView.distributeViewSizes();
		}
	}

	/** Replace the contents of a leaf without collapsing its branch or detaching siblings. */
	replaceView(location: GridLocation, view: IView): void {
		const leaf = this.leafAt(location);
		if (leaf.view === view) return;
		if (this.leaves.has(view)) throw new Error('GridView cannot contain the same view twice');
		validateViewConstraints(view);
		this.exitMaximizedView();
		this.mutate(() => {
			const { branch, index } = leaf.parent!;
			const size = branch.splitView.getViewLayoutSize(index);
			const replacement = this.createLeaf(view, size, leaf.visible);
			this.releaseLeaf(leaf);
			branch.splice(index, 1, [{ node: replacement, sizing: size }]);
		});
	}

	removeView(location: GridLocation, sizing?: Extract<Sizing, { type: 'distribute' | 'auto'; }>): IView {
		const distribute = sizing?.type === 'auto' ? 'auto' : sizing?.type === 'distribute';
		this.exitMaximizedView();
		const leaf = this.leafAt(location);
		if (this.leaves.size === 1) throw new Error('GridView cannot remove its last view');
		this.mutate(() => this.detachLeaf(leaf, distribute));
		return leaf.view;
	}

	private detachLeaf(leaf: LeafNode, distribute: boolean | 'auto'): void {
		const { branch, index } = leaf.parent!;
		const evenly = distribute === 'auto' ? branch.splitView.areViewsDistributed() : distribute;
		const share = distribute === 'auto' && !evenly ? branch.splitView.getViewSize(index) : 0;
		branch.splice(index, 1, []);
		if (share && branch.children.length) {
			const target = Math.max(0, index - 1);
			branch.splitView.resizeView(target, branch.splitView.getViewSize(target) + share);
		}
		this.releaseLeaf(leaf);
		if (evenly && branch.children.length > 1) branch.splitView.distributeViewSizes();
		this.collapse(branch);
	}

	private releaseLeaf(leaf: LeafNode): void {
		this.leaves.delete(leaf.view);
		this.nodes.deleteAndDispose(leaf);
		leaf.element.remove();
	}

	/** Resolve the destination after collapsing the source branch. Observers see only the final tree. */
	relocateView(source: GridLocation, destination: () => { location: GridLocation; sizing: number | Sizing; }, distribute: boolean | 'auto' = false): void {
		this.exitMaximizedView();
		const leaf = this.leafAt(source);
		if (this.leaves.size === 1) throw new Error('GridView cannot move its last view');
		const previous = this.snapshot();
		let failure: { error: unknown; } | undefined;
		this.mutate(() => {
			this.detachLeaf(leaf, distribute);
			try {
				const { location, sizing } = destination();
				this.insertView(leaf.view, sizing, location);
			} catch (error) {
				// Index paths can become invalid when a singleton branch is promoted.
				this.installRoot(previous);
				failure = { error };
			}
		});
		if (failure) throw failure.error;
	}

	/** Promote singleton branches and join adjacent splits along the same axis. */
	private collapse(branch: BranchNode): void {
		if (branch.children.length > 1) return;
		const child = branch.children[0];
		if (!branch.parent) {
			if (child instanceof BranchNode) {
				child.parent = undefined;
				child.setBoundarySashes({});
				this.element.append(child.element);
				this.root = child;
				this.nodes.deleteAndDispose(branch);
			}
			return;
		}
		const { branch: outer, index } = branch.parent;
		const replacement = child instanceof BranchNode
			? child.children.map((node, i) => ({ node, sizing: nodeSizing(node, child.splitView.getViewLayoutSize(i)) }))
			: child ? [{ node: child, sizing: nodeSizing(child, outer.splitView.getViewLayoutSize(index)) }] : [];
		outer.splice(index, 1, replacement);
		this.nodes.deleteAndDispose(branch);
		if (child instanceof BranchNode) this.nodes.deleteAndDispose(child);
		this.collapse(outer);
	}

	moveView(parentLocation: GridLocation, from: number, to: number): void {
		this.exitMaximizedView();
		const parent = this.node(parentLocation);
		if (!(parent instanceof BranchNode)) throw new Error('GridView parent location does not identify a branch');
		assertChildIndex(from, parent.children.length);
		assertChildIndex(to, parent.children.length);
		if (from !== to) this.mutate(() => parent.move(from, to));
	}

	swapViews(from: GridLocation, to: GridLocation): void {
		this.exitMaximizedView();
		const a = this.leafAt(from), b = this.leafAt(to);
		if (a === b) return;
		const x = a.parent!, y = b.parent!;
		this.mutate(() => {
			if (x.branch === y.branch) {
				x.branch.swap(x.index, y.index);
				return;
			}
			const sizeA = x.branch.splitView.getViewLayoutSize(x.index);
			const sizeB = y.branch.splitView.getViewLayoutSize(y.index);
			x.branch.splice(x.index, 1, [{ node: b, sizing: nodeSizing(b, sizeA) }]);
			y.branch.splice(y.index, 1, [{ node: a, sizing: nodeSizing(a, sizeB) }]);
		});
	}

	get viewCount(): number { return this.leaves.size; }

	hasView(view: IView): boolean { return this.leaves.has(view); }

	getViewLocation(view: IView): GridLocation {
		const leaf = this.leaf(view);
		const location: number[] = [];
		let node: LayoutNode = leaf;
		while (node.parent) {
			location.unshift(node.parent.index);
			node = node.parent.branch;
		}
		return location;
	}

	getView(): GridBranchNode;
	getView(location: GridLocation): GridNode;
	getView(location: GridLocation = []): GridNode {
		const snapshot = (node: LayoutNode): GridNode => {
			const weight = node.parent && (this.options.preserveSplitWeights) ? gridNodeSize(node, this.didLayout) : undefined;
			const box = { width: node.width, height: node.height, top: node.top, left: node.left };
			if (node instanceof LeafNode) {
				if (!node.visible && node.parent) {
					if (node.parent.branch.orientation === Orientation.HORIZONTAL) box.width = 0;
					else box.height = 0;
				}
				return {
					view: node.view,
					box, ...(weight !== undefined && { weight }),
					cachedVisibleSize: node.parent?.branch.splitView.getViewCachedVisibleSize(node.parent.index),
					maximized: this.maximized?.view === node.view,
				};
			}
			return { box, ...(weight !== undefined && { weight }), children: (node as BranchNode).children.map(snapshot) };
		};
		return snapshot(this.node(location));
	}

	getViewSize(location?: GridLocation): IDimension {
		const node = location ? this.node(location) : this.root;
		if (node instanceof LeafNode && !node.visible && node.parent) {
			const { branch, index } = node.parent;
			const primarySize =
				branch.splitView.getViewCachedVisibleSize(index) ??
				branch.splitView.getViewSize(index);
			return branch.orientation === Orientation.HORIZONTAL
				? { width: primarySize, height: branch.height }
				: { width: branch.width, height: primarySize };
		}
		return { width: node.width, height: node.height };
	}

	getViewCachedVisibleSize(location: GridLocation): number | undefined {
		const leaf = this.leafAt(location);
		if (!leaf.parent) return undefined;
		return leaf.parent.branch.splitView.getViewCachedVisibleSize(leaf.parent.index);
	}

	resizeView(location: GridLocation, dimension: Partial<IDimension>): void {
		this.exitMaximizedView();
		const leaf = this.leafAt(location);
		this.links.clear();
		if (dimension.width !== undefined) {
			assertDimension(dimension.width, 'view width');
			this.resizeOnAxis(leaf, Orientation.HORIZONTAL, dimension.width);
		}
		if (dimension.height !== undefined) {
			assertDimension(dimension.height, 'view height');
			this.resizeOnAxis(leaf, Orientation.VERTICAL, dimension.height);
		}
		this.linkSashes();
	}

	distributeViewSizes(location?: GridLocation): void {
		this.exitMaximizedView();
		const distribute = (node: LayoutNode): void => {
			if (!(node instanceof BranchNode)) return;
			node.splitView.distributeViewSizes();
			if (!location) node.children.forEach(distribute);
		};
		this.mutate(() => distribute(location ? this.node(location) : this.root));
	}

	expandView(location: GridLocation): void {
		this.exitMaximizedView();
		const leaf = this.leafAt(location);
		const expand = (node: LayoutNode): void => {
			if (!node.parent) return;
			const { branch, index } = node.parent;
			expand(branch);
			branch.splitView.resizeView(index, branch.orientation === Orientation.HORIZONTAL ? branch.width : branch.height);
		};
		this.mutate(() => expand(leaf));
	}

	isViewExpanded(location: GridLocation): boolean {
		if (this.maximized) return false;
		let node: LayoutNode = this.leafAt(location);
		while (node.parent) {
			const { branch, index } = node.parent;
			if (!branch.splitView.isViewExpanded(index)) return false;
			node = branch;
		}
		return true;
	}

	resizeViewInDirection(location: GridLocation, orientation: Orientation, before: boolean, amount: number): void {
		if (!Number.isFinite(amount) || !amount) return;
		let node: LayoutNode = this.leafAt(location);
		while (node.parent) {
			const { branch, index } = node.parent;
			node = branch;
			const boundary = before ? index - 1 : index;
			if (branch.orientation !== orientation || boundary < 0 || boundary >= branch.children.length - 1) continue;
			this.exitMaximizedView();
			const delta = before ? -amount : amount;
			const linked = branch.splitView.sashes[boundary]?.linkedSash;
			const partner = linked && branch.parent?.branch.children.find(child =>
				child instanceof BranchNode && child.splitView.sashes[boundary] === linked);
			const restore: (() => void)[] = [];
			rememberNestedSizes(branch.children[boundary]!, true, restore);
			rememberNestedSizes(branch.children[boundary + 1]!, false, restore);
			this.layingOut = true;
			try {
				branch.splitView.resizeSash(boundary, delta);
				if (partner instanceof BranchNode) partner.splitView.resizeSash(boundary, delta);
				for (const reset of restore) reset();
				this.links.clear();
				this.linkSashes();
			} finally {
				this.layingOut = false;
			}
			this._onDidChange.fire(undefined);
			return;
		}
	}

	isViewVisible(location: GridLocation): boolean {
		return this.leafAt(location).visible;
	}

	setViewVisible(location: GridLocation, visible: boolean): void {
		if (this.leafAt(location).visible === visible) return;
		this.exitMaximizedView();
		const wasLayingOut = this.layingOut;
		this.layingOut = true;
		try {
			this.links.clear();
			this.updateVisibility(this.leafAt(location), visible);
			this.linkSashes();
			if (this.didLayout) this.layout(this.layoutWidth, this.layoutHeight, this.layoutTop, this.layoutLeft);
		} finally {
			this.layingOut = wasLayingOut;
		}
		// Nested SplitViews participate in this change; observers see one completed operation.
		this._onDidChange.fire(undefined);
	}

	/** Keep the topology and visible view DOM attached while covering the other leaves. */
	maximizeView(location: GridLocation, excludeViews: readonly IView[] = []): void {
		const view = this.leafAt(location).view;
		if (this.maximized?.view === view) return;
		this.exitMaximizedView();
		const excluded = new Set(excludeViews);
		const retainedSizes = excludeViews.filter(candidate => candidate !== view && this.leaf(candidate).visible)
			.map(candidate => ({ leaf: this.leaf(candidate), size: this.getViewSize(this.getViewLocation(candidate)) }));
		this._onWillChangeViewMaximized.fire(true);
		const restore: (() => void)[] = [];
		for (const [node] of this.nodes) if (node instanceof BranchNode) restore.push(node.splitView.captureLayout());
		this.maximized = { view, restore };
		this.links.clear();
		this.layingOut = true;
		try {
			for (const leaf of this.leaves.values()) {
				this.updateVisibility(leaf, leaf.view === view || (excluded.has(leaf.view) && leaf.visible));
			}
			// Hiding siblings can give their space to an excluded navigation or shell
			// leaf. Return that space to the target before publishing the maximization.
			for (const { leaf, size } of retainedSizes) {
				this.resizeOnAxis(leaf, Orientation.HORIZONTAL, size.width);
				this.resizeOnAxis(leaf, Orientation.VERTICAL, size.height);
			}
		} finally {
			this.layingOut = false;
		}
		if (this.didLayout) this.layout(this.layoutWidth, this.layoutHeight, this.layoutTop, this.layoutLeft);
		this._onDidChangeViewMaximized.fire(true);
		this._onDidChange.fire(undefined);
	}

	exitMaximizedView(): void {
		if (!this.maximized) return;
		this._onWillChangeViewMaximized.fire(false);
		const { restore } = this.maximized;
		this.maximized = undefined;
		this.layingOut = true;
		try {
			for (const reset of restore) reset();
			this.linkSashes();
			if (this.didLayout) this.layout(this.layoutWidth, this.layoutHeight, this.layoutTop, this.layoutLeft);
		} finally {
			this.layingOut = false;
		}
		this._onDidChangeViewMaximized.fire(false);
		this._onDidChange.fire(undefined);
	}

	hasMaximizedView(): boolean {
		return this.maximized !== undefined;
	}

	isViewMaximized(location: GridLocation): boolean {
		return this.maximized?.view === this.leafAt(location).view;
	}

	private updateVisibility(leaf: LeafNode, visible: boolean): void {
		if (leaf.visible === visible) return;
		leaf.visible = visible;
		let node: LayoutNode = leaf;
		while (node.parent) {
			const { branch, index } = node.parent;
			branch.splitView.setViewVisible(index, node.isVisible());
			node = branch;
		}
	}

	getViewMap(map: Map<IView, HTMLElement>, node: LayoutNode = this.root): void {
		if (node instanceof LeafNode) map.set(node.view, node.element);
		else if (node instanceof BranchNode) for (const child of node.children) this.getViewMap(map, child);
	}

	trySet2x2(): void {
		this.links.clear();
		this.linkSashes();
	}

	private mutate(change: () => void): void {
		const focused = this.element.ownerDocument.activeElement as HTMLElement | null;
		const restoreFocus = focused && this.element.contains(focused);
		this.rebuilding = this.layingOut = true;
		try {
			change();
			this.links.clear();
			this.boundarySashes = this._boundarySashes;
			this.root.setEdgeSnapping(this._edgeSnapping);
			this.linkSashes();
			// Visibility callbacks may query sibling locations. Publish newly attached
			// leaves only after the root and all parent links have been installed.
			for (const leaf of this.added) leaf.view.setVisible?.(leaf.visible);
			if (this.didLayout) this.root.layout(this.layoutWidth, this.layoutHeight, this.layoutTop, this.layoutLeft);
		} finally {
			this.added.clear();
			this.rebuilding = this.layingOut = false;
			if (restoreFocus && focused.isConnected && !focused.closest('[hidden]')) focused.focus({ preventScroll: true });
		}
		this._onDidChange.fire(undefined);
	}

	private linkSashes(): void {
		for (const [node] of this.nodes) if (node instanceof BranchNode) node.tryLink2x2Sashes(this.links);
	}

	private rebuild(descriptor: ISerializedGridView): void {
		const previous = new Map([...this.leaves].map(([view, leaf]) => [view, leaf.visible]));
		this.mutate(() => {
			this.installRoot(descriptor);
			for (const leaf of this.added) if (previous.get(leaf.view) === leaf.visible) this.added.delete(leaf);
		});
	}

	private installRoot(descriptor: ISerializedGridView): void {
		this.nodes.clearAndDisposeAll();
		this.leaves.clear();
		this.added.clear();
		const root = this.createNode(descriptor.root, descriptor.orientation, descriptor.width, descriptor.height);
		if (!(root instanceof BranchNode)) throw new TypeError('GridView root must be a branch');
		this.root = root;
		this.element.append(root.element);
	}

	private createBranch(orientation: Orientation, size: number, children?: INodeDescriptor[]): BranchNode {
		const branch = new BranchNode(orientation, size, this.element, {
			...this.options, sashPresentation: this.sashPresentation, styles: this.styles,
		}, children);
		const store = this.nodes.set(branch, new DisposableStore());
		store.add(branch);
		store.add(branch.splitView.onDidScroll(() => this._onDidScroll.fire()));
		store.add(branch.splitView.onDidChangeViewSizes(() => {
			if (!this.layingOut) this._onDidChange.fire(undefined);
		}));
		store.add(branch.splitView.onDidSashChange(() => this._onDidSashChange.fire()));
		store.add(branch.splitView.onDidSashReset(index => {
			const location = [index];
			let node: LayoutNode = branch;
			while (node.parent) {
				location.unshift(node.parent.index);
				node = node.parent.branch;
			}
			this._onDidSashReset.fire(location);
		}));
		return branch;
	}

	private createLeaf(view: IView, initialSize: number, visible = true): LeafNode {
		const leaf = new LeafNode(view, visible, initialSize, () => !this.rebuilding, size => {
			if (size && !this.rebuilding) this.resizeView(this.getViewLocation(view), size);
			else if (this.didLayout && !this.rebuilding) this.layout(this.layoutWidth, this.layoutHeight, this.layoutTop, this.layoutLeft);
		});
		this.leaves.set(view, leaf);
		this.added.add(leaf);
		this.nodes.set(leaf, new DisposableStore()).add(leaf);
		return leaf;
	}

	/** Both restored grids and live edits carry view objects in the leaf data at this point. */
	private createNode(descriptor: ISerializedNode, axis: Orientation, width: number, height: number): BranchNode | LeafNode {
		const node = descriptor.type === 'leaf'
			? this.createLeaf(descriptor.data as IView, descriptor.size, descriptor.visible)
			: this.createBranch(axis, descriptor.size, descriptor.data.map(child => ({
				node: this.createNode(child, orthogonal(axis),
					axis === Orientation.HORIZONTAL ? child.size : width,
					axis === Orientation.VERTICAL ? child.size : height),
				visible: child.visible,
			})));
		node.width = width;
		node.height = height;
		return node;
	}

	private resizeOnAxis(
		leaf: LeafNode,
		orientation: Orientation,
		size: number,
	): void {
		let node: LayoutNode = leaf;
		while (node.parent) {
			const { branch, index } = node.parent;
			if (branch.orientation === orientation) {
				branch.splitView.resizeView(index, size);
				return;
			}
			node = branch;
		}
	}

	private node(location: GridLocation): LayoutNode {
		let node: LayoutNode = this.root;
		for (const index of location) {
			if (!(node instanceof BranchNode)) {
				throw new Error('GridView location traverses through a leaf');
			}
			assertChildIndex(index, node.children.length);
			node = node.children[index]!;
		}
		return node;
	}

	private leafAt(location: GridLocation): LeafNode {
		const node = this.node(location);
		if (!(node instanceof LeafNode)) {
			throw new Error('GridView location does not identify a leaf');
		}
		return node;
	}

	private leaf(view: IView): LeafNode {
		const leaf = this.leaves.get(view);
		if (!leaf) throw new Error('Grid view is not registered');
		return leaf;
	}

	private snapshot(): ISerializedGridView {
		const capture = (node: LayoutNode): ISerializedNode => {
			const size = gridNodeSize(node, this.didLayout);
			if (node instanceof LeafNode) return { type: 'leaf', size, visible: node.visible, data: node.view };
			return { type: 'branch', size, data: (node as BranchNode).children.map(capture) };
		};
		return { orientation: this.orientation, width: this.width, height: this.height, root: capture(this.root) };
	}
}

// Moving an outer edge should leave interior separators stationary. Restore from the far edge inward.
function rememberNestedSizes(node: LayoutNode, end: boolean, restore: (() => void)[]): void {
	if (!(node instanceof BranchNode)) return;
	for (const child of node.children) {
		if (!(child instanceof BranchNode)) continue;
		const split = child.splitView;
		const sizes = child.children.map((_, index) => split.getViewSize(index));
		restore.push(() => {
			for (let i = 0; i < sizes.length - 1; i++) {
				const index = end ? i : sizes.length - 1 - i;
				const delta = sizes[index]! - split.getViewSize(index);
				split.resizeSash(end ? index : index - 1, end ? delta : -delta);
			}
		});
		rememberNestedSizes(child.children[end ? sizes.length - 1 : 0]!, end, restore);
	}
}

function gridNodeSize(node: LayoutNode, didLayout: boolean): number {
	if (node.parent) {
		const { branch, index } = node.parent;
		return branch.splitView.getViewLayoutSize(index);
	}
	if (!didLayout) return node.initialSize;
	return node instanceof BranchNode && node.orientation === Orientation.VERTICAL ? node.width : node.height;
}

function sameBoundarySashes(left: BoundarySashes, right: BoundarySashes): boolean {
	return left.start === right.start && left.end === right.end && left.orthogonalStart === right.orthogonalStart && left.orthogonalEnd === right.orthogonalEnd;
}

function initialViewSize(sizing: number | Sizing, parent: LayoutNode): number {
	if (typeof sizing === 'number') return sizing;
	if (sizing.type === 'invisible') return sizing.cachedVisibleSize;
	const size = parent instanceof BranchNode
		? (parent.orientation === Orientation.HORIZONTAL ? parent.width : parent.height)
		: Math.max(parent.width, parent.height);
	return (size || parent.initialSize) / (parent instanceof BranchNode ? parent.children.length + 1 : 2);
}

function nodeSizing(node: LayoutNode, size: number): number | Sizing {
	return node.isVisible() ? size : { type: 'invisible', cachedVisibleSize: size };
}

function validateGrid(grid: ISerializedGridView): void {
	if (!grid || (grid.orientation !== Orientation.HORIZONTAL && grid.orientation !== Orientation.VERTICAL) || grid.root?.type !== 'branch') {
		throw new TypeError('Invalid GridView root or orientation');
	}
	assertDimension(grid.width, 'width');
	assertDimension(grid.height, 'height');
	let maximized = false;
	const check = (node: ISerializedNode, depth: number): void => {
		if (!node || depth > 64 || (node.visible !== undefined && typeof node.visible !== 'boolean')) throw new TypeError('Invalid GridView serialized node');
		assertDimension(node.size, 'serialized size');
		if (node.type === 'branch') {
			if (!Array.isArray(node.data) || !node.data.length) throw new TypeError('Invalid GridView serialized branch');
			for (const child of node.data) check(child, depth + 1);
		} else if (node.type !== 'leaf' || (node.maximized !== undefined && typeof node.maximized !== 'boolean') || (node.maximized && (maximized || node.visible === false))) {
			throw new TypeError('Invalid GridView serialized leaf');
		} else if (node.maximized) maximized = true;
	};
	check(grid.root, 0);
}

function splitLocation(location: GridLocation): [GridLocation, number] {
	if (location.length === 0) {
		throw new Error('GridView location must include a child index');
	}
	return [location.slice(0, -1), location[location.length - 1]!];
}

function assertInsertionIndex(index: number, length: number): void {
	if (!Number.isInteger(index) || index < 0 || index > length) {
		throw new RangeError(`GridView insertion index is out of range: ${index}`);
	}
}

function assertChildIndex(index: number, length: number): void {
	if (!Number.isInteger(index) || index < 0 || index >= length) {
		throw new RangeError(`GridView child index is out of range: ${index}`);
	}
}

function assertDimension(value: number, name: string): void {
	if (!isFiniteNumber(value) || value < 0) {
		throw new RangeError(`GridView ${name} must be a non-negative finite number`);
	}
}

function validateViewConstraints(view: IView): void {
	for (
		const [minimum, maximum, axis] of [
			[view.minimumWidth, view.maximumWidth, 'width'],
			[view.minimumHeight, view.maximumHeight, 'height'],
		] as const
	) {
		assertDimension(minimum, `view minimum ${axis}`);
		if (typeof maximum !== 'number' || Number.isNaN(maximum) || maximum < minimum) {
			throw new RangeError(
				`GridView view maximum ${axis} must be at least its minimum ${axis}`,
			);
		}
	}
}

export function orthogonal(
	orientation: Orientation,
): Orientation {
	return orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL;
}

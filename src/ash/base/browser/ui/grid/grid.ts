import { Orientation } from '../sash/sash.js';
import { type IDimension } from '../../dom.js';
import { Event } from '../../../common/event.js';
import { Disposable } from '../../../common/lifecycle.js';
import { GridView, orthogonal, type Box, type GridLocation, type IGridViewOptions, type IGridViewStyles, type ISerializedGridView, type ISerializedNode, type IView as IGridView, type IViewDeserializer } from './gridview.js';
import type { Sizing as SplitSizingRequest } from '../splitview/splitview.js';
import type { IBoundarySashes, SashPresentation } from '../sash/sash.js';

export { Orientation, LayoutPriority, orthogonal } from './gridview.js';
export type { IViewSize, IViewDeserializer, ISerializedLeafNode, ISerializedBranchNode, ISerializedNode } from './gridview.js';

export interface IView extends IGridView {
	readonly preferredWidth?: number;
	readonly preferredHeight?: number;
}
export interface ISerializableView extends IView { toJSON(): object; }
export interface IGridOptions extends IGridViewOptions { }
export interface IGridStyles extends IGridViewStyles { }
export interface ISerializedGrid extends ISerializedGridView { }
export interface GridLeafNode<T extends IView> {
	readonly view: T;
	readonly box: Box;
	readonly cachedVisibleSize: number | undefined;
	readonly maximized: boolean;
	readonly weight?: number;
}
export interface GridBranchNode<T extends IView> {
	readonly children: GridNode<T>[];
	readonly box: Box;
	readonly weight?: number;
}
export type GridNode<T extends IView> = GridBranchNode<T> | GridLeafNode<T>;

export function isGridBranchNode<T extends IView>(node: GridNode<T>): node is GridBranchNode<T> {
	return 'children' in node;
}

export type GridLeafNodeDescriptor<T> = { size?: number; data?: T; };
export type GridBranchNodeDescriptor<T> = { size?: number; groups: GridNodeDescriptor<T>[]; };
export type GridNodeDescriptor<T> = GridLeafNodeDescriptor<T> | GridBranchNodeDescriptor<T>;
export type GridDescriptor<T> = GridBranchNodeDescriptor<T> & { orientation: Orientation; };

export enum Direction {
	Up,
	Down,
	Left,
	Right,
}

export type DistributeSizing = { type: 'distribute'; };
export type SplitSizing = { type: 'split'; };
export type AutoSizing = { type: 'auto'; };
export type InvisibleSizing = { type: 'invisible'; cachedVisibleSize: number; };
export type Sizing = DistributeSizing | SplitSizing | AutoSizing | InvisibleSizing;

export const Sizing = {
	Distribute: { type: 'distribute' } as const,
	Split: { type: 'split' } as const,
	Auto: { type: 'auto' } as const,
	Invisible(cachedVisibleSize: number) {
		return { type: 'invisible', cachedVisibleSize } as const;
	},
};

/**
 * Identity-addressed wrapper over GridView.
 *
 * Grid keeps common call sites independent of GridLocation while GridView owns
 * the indexed tree and nested SplitViews.
 */
export class Grid<TView extends IView = IView> extends Disposable {
	protected readonly gridview: GridView;

	readonly onDidChange: Event<IDimension | undefined>;
	/** Ash extension: a user pointer or keyboard resize has completed, independently of code-driven geometry. */
	readonly onDidSashChange: Event<void>;
	/** Ash extension: a user's double-click reset has been applied to the current tree. */
	readonly onDidSashReset: Event<void>;
	readonly onDidScroll: Event<void>;
	readonly onWillChangeViewMaximized: Event<boolean>;
	readonly onDidChangeViewMaximized: Event<boolean>;

	get element(): HTMLDivElement { return this.gridview.element; }
	get orientation(): Orientation { return this.gridview.orientation; }
	set orientation(orientation: Orientation) { this.gridview.orientation = orientation; }
	get width(): number { return this.gridview.width; }
	get height(): number { return this.gridview.height; }
	get minimumWidth(): number { return this.gridview.minimumWidth; }
	get maximumWidth(): number { return this.gridview.maximumWidth; }
	get minimumHeight(): number { return this.gridview.minimumHeight; }
	get maximumHeight(): number { return this.gridview.maximumHeight; }
	get edgeSnapping(): boolean { return this.gridview.edgeSnapping; }
	get sashPresentation(): SashPresentation { return this.gridview.sashPresentation; }

	get boundarySashes(): IBoundarySashes { return this.gridview.boundarySashes; }
	set boundarySashes(sashes: IBoundarySashes) { this.gridview.boundarySashes = sashes; }

	style(styles: IGridStyles): void { this.gridview.style(styles); }

	set edgeSnapping(enabled: boolean) {
		this.gridview.edgeSnapping = enabled;
	}

	set sashPresentation(presentation: SashPresentation) {
		this.gridview.sashPresentation = presentation;
	}

	constructor(view: TView | GridView, options: IGridOptions = {}) {
		super();
		if (view instanceof GridView) {
			this.gridview = this._register(view);
		} else {
			this.gridview = this._register(new GridView({ ...options, document: view.element.ownerDocument }));
			this._addView(view, 0, [0]);
		}
		this.onDidChange = this.gridview.onDidChange;
		this.onDidSashChange = this.gridview.onDidSashChange;
		this._register(this.gridview.onDidSashReset(location => this.resetSash(location)));
		this.onDidSashReset = Event.map(this.gridview.onDidSashReset, () => undefined);
		this.onDidScroll = this.gridview.onDidScroll;
		this.onWillChangeViewMaximized = this.gridview.onWillChangeViewMaximized;
		this.onDidChangeViewMaximized = this.gridview.onDidChangeViewMaximized;
	}

	private resetSash(location: GridLocation): void {
		const parent = location.slice(0, -1);
		const index = location.at(-1)!;
		const horizontal = (this.orientation === Orientation.HORIZONTAL) !== (parent.length % 2 === 1);
		for (const adjacent of [index, index + 1]) {
			const node = this.gridview.getView([...parent, adjacent]);
			if (!('view' in node)) continue;
			const view = node.view as TView;
			const size = horizontal ? view.preferredWidth : view.preferredHeight;
			if (size !== undefined) {
				this.resizeView(view, horizontal ? { width: Math.round(size) } : { height: Math.round(size) });
				return;
			}
		}
		this.gridview.distributeViewSizes(parent);
	}

	layout(width: number, height: number, top = 0, left = 0): void {
		this.gridview.layout(width, height, top, left);
	}

	addView(
		newView: TView,
		sizing: number | Sizing,
		referenceView: TView,
		direction: Direction,
	): void {
		if (this.gridview.hasView(newView)) {
			throw new Error('Grid cannot contain the same view twice');
		}
		if (this.gridview.viewCount === 1 && this.gridview.hasView(referenceView)) {
			this.orientation = direction === Direction.Left || direction === Direction.Right ? Orientation.HORIZONTAL : Orientation.VERTICAL;
		}
		const referenceLocation = this.getViewLocation(referenceView);
		const location = getRelativeLocation(
			this.gridview.orientation,
			referenceLocation,
			direction,
		);
		this._addView(newView, toGridViewSizing(sizing, referenceLocation), location);
	}

	protected _addView(view: TView, size: number | SplitSizingRequest, location: GridLocation): void {
		this.gridview.addView(view, size, location);
	}

	replaceView(view: TView, replacement: TView): void {
		this.gridview.replaceView(this.getViewLocation(view), replacement);
	}

	removeView(view: TView, sizing?: Sizing): void {
		const location = this.getViewLocation(view);
		const index = location.at(-1)!;
		this.gridview.removeView(location, sizing?.type === 'auto'
			? { type: 'auto', index: index === 0 ? 1 : index - 1 }
			: sizing?.type === 'distribute' ? sizing : undefined);
	}

	moveView(
		view: TView,
		sizing: number | Sizing,
		referenceView: TView,
		direction: Direction,
	): void {
		if (view === referenceView) {
			throw new Error('Grid cannot move a view relative to itself');
		}
		const sourceLocation = this.getViewLocation(view);
		const referenceLocation = this.getViewLocation(referenceView);
		const targetLocation = getRelativeLocation(
			this.gridview.orientation,
			referenceLocation,
			direction,
		);
		const sourceParent = sourceLocation.slice(0, -1);
		const targetParent = targetLocation.slice(0, -1);
		if (locationsEqual(sourceParent, targetParent)) {
			const from = sourceLocation[sourceLocation.length - 1]!;
			let to = targetLocation[targetLocation.length - 1]!;
			if (from < to) to -= 1;
			this.gridview.moveView(sourceParent, from, to);
			return;
		}
		this.gridview.relocateView(sourceLocation, () => {
			const reference = this.getViewLocation(referenceView);
			return {
				location: getRelativeLocation(this.orientation, reference, direction),
				sizing: toGridViewSizing(sizing, reference),
			};
		}, distributeOnRemoval(sizing));
	}

	/** The destination is indexed in the tree after removing the source. */
	moveViewTo(view: TView, location: GridLocation): void {
		const source = this.getViewLocation(view);
		if (!location.length) throw new Error('Grid move destination cannot be the root');
		const parent = source.slice(0, -1);
		if (locationsEqual(parent, location.slice(0, -1))) {
			this.gridview.moveView(parent, source.at(-1)!, location.at(-1)!);
			return;
		}
		this.exitMaximizedView();
		const size = this.getViewSize(view);
		const cached = this.getViewCachedVisibleSize(view);
		const axis = parent.length % 2 ? orthogonal(this.orientation) : this.orientation;
		const sizing = cached === undefined ? (axis === Orientation.HORIZONTAL ? size.width : size.height) : Sizing.Invisible(cached);
		this.gridview.relocateView(source, () => ({ sizing, location }));
	}

	swapViews(first: TView, second: TView): void {
		this.gridview.swapViews(this.getViewLocation(first), this.getViewLocation(second));
	}

	getViews(): GridBranchNode<TView> { return this.gridview.getView() as GridBranchNode<TView>; }

	getViewCachedVisibleSize(view: TView): number | undefined {
		return this.gridview.getViewCachedVisibleSize(this.getViewLocation(view));
	}

	getViewSize(view?: TView): IDimension {
		return this.gridview.getViewSize(view ? this.getViewLocation(view) : undefined);
	}

	/** Navigate from committed layout coordinates, independently of content insets and animation. */
	public getNeighborViews(view: TView, direction: Direction, wrap = false): TView[] {
		if (!this.isViewVisible(view)) { return []; }
		const source = this.gridview.getView(this.getViewLocation(view)).box;
		const horizontal = direction === Direction.Left || direction === Direction.Right;
		const forward = direction === Direction.Right || direction === Direction.Down;
		const sourceStart = horizontal ? source.top : source.left;
		const sourceEnd = horizontal ? source.top + source.height : source.left + source.width;
		let boundary = horizontal ? (forward ? source.left + source.width : source.left) : (forward ? source.top + source.height : source.top);
		const root = this.getViews();
		const origin = horizontal ? root.box.left : root.box.top;
		const end = origin + (horizontal ? this.width : this.height);
		if (wrap && boundary === (forward ? end : origin)) boundary = forward ? origin : end;
		const candidates: { view: TView; gap: number; offset: number; }[] = [];
		const collect = (node: GridNode<TView>): void => {
			if ('children' in node) return node.children.forEach(collect);
			const candidate = node.view as TView;
			const bounds = node.box;
			if (candidate === view || !bounds.width || !bounds.height) return;
			const start = horizontal ? bounds.top : bounds.left;
			const end = horizontal ? bounds.top + bounds.height : bounds.left + bounds.width;
			if (Math.min(sourceEnd, end) <= Math.max(sourceStart, start)) return;
			const edge = horizontal ? (forward ? bounds.left : bounds.left + bounds.width) : (forward ? bounds.top : bounds.top + bounds.height);
			const gap = forward ? edge - boundary : boundary - edge;
			if (gap < -0.5) return;
			candidates.push({ view: candidate, gap, offset: Math.abs(start + end - sourceStart - sourceEnd) });
		};
		collect(root);
		candidates.sort((left, right) => left.gap - right.gap || left.offset - right.offset);
		const nearest = candidates[0]?.gap;
		return candidates.filter(candidate => candidate.gap <= nearest! + 0.5).map(candidate => candidate.view);
	}

	resizeView(view: TView, dimension: Partial<IDimension>): void {
		this.gridview.resizeView(this.getViewLocation(view), dimension);
	}

	resizeViewInDirection(view: TView, direction: Direction, amount: number): void {
		const horizontal = direction === Direction.Left || direction === Direction.Right;
		this.gridview.resizeViewInDirection(this.getViewLocation(view), horizontal ? Orientation.HORIZONTAL : Orientation.VERTICAL,
			direction === Direction.Left || direction === Direction.Up, amount);
	}

	expandView(view: TView): void { this.gridview.expandView(this.getViewLocation(view)); }

	isViewExpanded(view: TView): boolean { return this.gridview.isViewExpanded(this.getViewLocation(view)); }

	distributeViewSizes(): void { this.gridview.distributeViewSizes(); }

	isViewVisible(view: TView): boolean {
		return this.gridview.isViewVisible(this.getViewLocation(view));
	}

	setViewVisible(view: TView, visible: boolean, sizing?: DistributeSizing): void {
		const path = this.getViewLocation(view);
		this.gridview.setViewVisible(path, visible);
		if (visible && sizing) this.gridview.distributeViewSizes(path.slice(0, -1));
	}

	maximizeView(view: TView, excludeViews: readonly TView[] = []): void {
		if (this.gridview.viewCount < 2) throw new Error('Grid needs at least two views to maximize');
		this.gridview.maximizeView(this.getViewLocation(view), excludeViews);
	}

	exitMaximizedView(): void {
		this.gridview.exitMaximizedView();
	}

	hasMaximizedView(): boolean {
		return this.gridview.hasMaximizedView();
	}

	isViewMaximized(view: TView): boolean {
		return this.gridview.isViewMaximized(this.getViewLocation(view));
	}

	private getViewLocation(view: TView): GridLocation {
		return this.gridview.getViewLocation(view);
	}
}

/** A Grid whose view identity and runtime geometry can cross persistence boundaries. */
export class SerializableGrid<TView extends ISerializableView> extends Grid<TView> {
	private initialLayout = true;

	override layout(width: number, height: number, top = 0, left = 0): void {
		super.layout(width, height, top, left);
		if (this.initialLayout) {
			this.initialLayout = false;
			this.gridview.trySet2x2();
		}
	}

	static deserialize<T extends ISerializableView>(json: ISerializedGrid, deserializer: IViewDeserializer<T>, options: IGridOptions = {}): SerializableGrid<T> {
		return new SerializableGrid<T>(GridView.deserialize(json, deserializer, options));
	}

	static from<T extends ISerializableView>(descriptor: GridDescriptor<T>, options: IGridOptions = {}): SerializableGrid<T> {
		return SerializableGrid.deserialize(createSerializedGrid(descriptor), { fromJSON: data => data as T }, options);
	}

	serialize(): ISerializedGrid {
		const encode = (node: GridNode<TView>, axis: Orientation): ISerializedNode => {
			const size = node.weight ?? (axis === Orientation.HORIZONTAL ? node.box.width : node.box.height);
			if (isGridBranchNode(node)) {
				const data = node.children.map(child => encode(child, orthogonal(axis)));
				return { type: 'branch', size, data, ...(data.every(child => child.visible === false) && { visible: false }) };
			}
			const data = node.view.toJSON();
			if (node.cachedVisibleSize !== undefined) return { type: 'leaf', data, size: node.cachedVisibleSize, visible: false };
			return { type: 'leaf', size, data, ...(node.maximized && { maximized: true }) };
		};
		return { orientation: this.orientation, width: this.width, height: this.height, root: encode(this.getViews(), orthogonal(this.orientation)) };
	}
}

export function sanitizeGridNodeDescriptor<T>(node: GridNodeDescriptor<T>, rootNode: boolean): void {
	if (!('groups' in node)) return;
	if (!rootNode && node.groups.length <= 1) {
		const child = node.groups[0];
		Reflect.deleteProperty(node, 'groups');
		if (child && 'data' in child) Object.assign(node, { data: child.data });
		return;
	}
	const missing = node.groups.filter(child => !child.size);
	const total = node.groups.reduce((sum, child) => sum + (child.size || 0), 0);
	for (const child of missing) child.size = (total || 1) / missing.length;
	for (const child of node.groups) sanitizeGridNodeDescriptor(child, false);
}

export function createSerializedGrid<T>(descriptor: GridDescriptor<T>): ISerializedGrid {
	sanitizeGridNodeDescriptor(descriptor, true);
	const encode = (node: GridNodeDescriptor<T>): ISerializedNode => 'groups' in node
		? { type: 'branch', data: node.groups.map(encode), size: node.size! }
		: { type: 'leaf', data: node.data, size: node.size! };
	const root = encode(descriptor);
	const primary = descriptor.groups.reduce((sum, child) => sum + child.size!, 0) || 1;
	const cross = descriptor.size || Math.max(1, ...descriptor.groups.map(child => 'groups' in child
		? child.groups.reduce((sum, item) => sum + item.size!, 0) : 0));
	const horizontal = descriptor.orientation === Orientation.HORIZONTAL;
	return { root, orientation: descriptor.orientation, width: horizontal ? primary : cross, height: horizontal ? cross : primary };
}

function distributeOnRemoval(sizing?: Sizing | number): boolean | 'auto' {
	if (typeof sizing === 'number') return false;
	return sizing?.type === 'auto' ? 'auto' : sizing?.type === 'distribute';
}

function toGridViewSizing(
	sizing: number | Sizing,
	referenceLocation: GridLocation,
): number | SplitSizingRequest {
	if (typeof sizing === 'number') return sizing;
	if (sizing.type === 'split' || sizing.type === 'auto') {
		return {
			type: sizing.type,
			index: referenceLocation[referenceLocation.length - 1]!,
		};
	}
	return sizing;
}

export function getRelativeLocation(
	rootOrientation: Orientation,
	location: GridLocation,
	direction: Direction,
): GridLocation {
	const parentDepth = location.length - 1;
	const parentOrientation = parentDepth % 2 === 0
		? rootOrientation
		: orthogonal(rootOrientation);
	const directionOrientation =
		direction === Direction.Left || direction === Direction.Right
			? Orientation.HORIZONTAL
			: Orientation.VERTICAL;
	if (parentOrientation === directionOrientation) {
		const parentLocation = location.slice(0, -1);
		const referenceIndex = location[location.length - 1]!;
		const index =
			direction === Direction.Right || direction === Direction.Down
				? referenceIndex + 1
				: referenceIndex;
		return [...parentLocation, index];
	}
	const index = direction === Direction.Right || direction === Direction.Down ? 1 : 0;
	return [...location, index];
}

function locationsEqual(left: GridLocation, right: GridLocation): boolean {
	return left.length === right.length &&
		left.every((index, position) => index === right[position]);
}

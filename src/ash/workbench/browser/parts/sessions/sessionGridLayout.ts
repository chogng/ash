import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { scheduleAtNextAnimationFrame, isHTMLElement, type IDimension } from '../../../../base/browser/dom.js';
import { Direction, SerializableGrid, Sizing, type ISerializedGrid, type ISerializedNode, type ISerializableView, type IView } from '../../../../base/browser/ui/grid/grid.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { ISessionGridRestoreState, SessionGridSnapshot, SessionGridNode } from './sessionGridState.js';

interface ISessionGridEntry {
	readonly id: string;
	readonly view: IView;
}

/** Owns conversation geometry, independently of document editors and their tabs. */
export class SessionGridLayout extends Disposable {
	readonly element: HTMLElement;
	private readonly _onDidChangeLayout = this._register(new Emitter<SessionGridSnapshot>());
	readonly onDidChangeLayout = this._onDidChangeLayout.event;
	private readonly grid = this._register(new MutableDisposable<SerializableGrid<SessionGridItem>>());
	private readonly gridListener = this._register(new MutableDisposable<IDisposable>());
	private readonly restoreFrame = this._register(new MutableDisposable<IDisposable>());
	private items: readonly SessionGridItem[] = [];
	private savedLayout: SessionGridSnapshot | undefined;
	private legacyWidths: ReadonlyMap<string, number> | undefined;
	private restoring = false;
	private restorePending = false;
	private changing = false;
	private visible = true;
	private persistLayout = true;
	private dimension: IDimension | undefined;

	constructor(container: HTMLElement, initialView: IView, restored: ISessionGridRestoreState = {}) {
		super();
		this.element = container.ownerDocument.createElement('div');
		this.element.className = 'ash-sessions-chat-grid';
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.savedLayout = restored.layout;
		this.legacyWidths = restored.widths;
		this.restoring = this.savedLayout !== undefined;
		this.restorePending = this.restoring || this.legacyWidths !== undefined;
		this.reconcile([{ id: 'empty', view: initialView }], 'empty');
	}

	/** Returns the last complete split tree when a save can safely replace the stored geometry. */
	serialize(): SessionGridSnapshot | undefined {
		if (this.changing || this.restorePending || this.restoring) return undefined;
		return this.savedLayout;
	}

	reconcile(entries: readonly ISessionGridEntry[], active: string, persistLayout = true): void {
		if (!entries.length) throw new Error('A Sessions grid must have at least one view');
		if (persistLayout !== this.persistLayout) {
			this.restoreFrame.clear();
			this.persistLayout = persistLayout;
			// The desktop Chat slot shares this grid without replacing the saved Agent splits.
			if (persistLayout && this.savedLayout && !this.restoring && !this.legacyWidths) {
				const savedIds = layoutIds(this.savedLayout);
				// A single pane already fills the grid. Rebuilding it next frame blurs the focused input.
				this.restorePending = savedIds.size > 1 && entries.every(entry => entry.id === 'empty' || savedIds.has(entry.id));
			}
		}
		const previous = this.items;
		const retained = new Map(previous.map(item => [item.entry.view, item]));
		const renames = new Map<string, string>();
		const next = entries.map(entry => {
			const item = retained.get(entry.view);
			if (!item) return new SessionGridItem(entry);
			if (item.entry.id !== entry.id) renames.set(item.entry.id, entry.id);
			item.entry = entry;
			return item;
		});
		if (persistLayout && this.savedLayout && renames.size) this.savedLayout = renameLayout(this.savedLayout, renames);
		if (persistLayout && this.restoring && this.savedLayout) {
			const savedIds = layoutIds(this.savedLayout);
			if (entries.some(entry => entry.id !== 'empty' && !savedIds.has(entry.id))) {
				// Explicit navigation supersedes unresolved provider restoration.
				this.restoring = false;
				this.savedLayout = undefined;
				this.restorePending = this.legacyWidths !== undefined;
			} else if (next.some(item => !previous.includes(item))) {
				this.restorePending = true;
			}
		}
		const changed = previous.length !== next.length || previous.some((item, index) => item !== next[index]);
		this.changing = true;
		try {
			const grid = this.grid.value;
			if (grid?.hasMaximizedView() && (changed || !next.some(item => item.entry.id === active && grid.isViewMaximized(item)))) {
				this.preserveFocus(() => grid.exitMaximizedView());
			}
			if (changed) this.preserveFocus(() => {
				this.updateGrid(next);
				if (!persistLayout) this.fitChatPanes(next);
			});
			this.items = next;
			this.element.classList.toggle('split', next.length > 1);
			for (const item of next) {
				item.element.classList.toggle('active', item.entry.id === active);
				item.element.setAttribute('aria-current', item.entry.id === active ? 'true' : 'false');
			}
		} finally {
			this.changing = false;
		}
		if (changed || renames.size || !this.savedLayout) this.captureLayout();
		this.scheduleRestore();
	}

	private updateGrid(next: readonly SessionGridItem[]): void {
		const grid = this.grid.value;
		if (!grid) {
			this.replaceGrid(horizontalLayout(next, this.dimension?.width ?? next.length));
			return;
		}

		const previous = new Set(this.items);
		const requested = new Set(next);
		const added = next.filter(item => !previous.has(item));
		const order: SessionGridItem[] = [];
		for (const item of this.items) {
			if (requested.has(item)) {
				order.push(item);
				continue;
			}
			// A detached chat can inherit a nested split without disturbing its neighbors.
			const replacement = added.shift();
			if (replacement) {
				grid.replaceView(item, replacement);
				order.push(replacement);
			} else {
				grid.removeView(item);
			}
		}
		for (const item of added) {
			grid.addView(item, Sizing.Split, order.at(-1)!, !this.persistLayout && grid.orientation === Orientation.VERTICAL ? Direction.Down : Direction.Right);
			order.push(item);
		}
		for (const [index, item] of next.entries()) {
			const current = order[index]!;
			if (item === current) continue;
			const target = order.indexOf(item);
			grid.swapViews(current, item);
			order[target] = current;
			order[index] = item;
		}
	}

	neighbor(id: string, direction: Direction): string | undefined {
		const item = this.items.find(candidate => candidate.entry.id === id);
		return item && this.grid.value!.getNeighborViews(item, direction)[0]?.entry.id;
	}

	toggleMaximized(id: string): boolean | undefined {
		const item = this.items.find(candidate => candidate.entry.id === id);
		const grid = this.grid.value;
		if (!item || !grid || this.items.length < 2) return;
		this.restoreFrame.clear();
		this.preserveFocus(() => {
			if (grid.isViewMaximized(item)) {
				grid.exitMaximizedView();
			} else {
				grid.maximizeView(item);
			}
		});
		this.scheduleRestore();
		return grid.isViewMaximized(item);
	}

	private fitChatPanes(items: readonly SessionGridItem[]): void {
		const grid = this.grid.value;
		if (!grid || !this.dimension || grid.hasMaximizedView()) return;
		const stacked = items.length > 1 && this.dimension.width < items.reduce((width, item) => width + item.minimumWidth, 0);
		const orientation = stacked ? Orientation.VERTICAL : Orientation.HORIZONTAL;
		if (grid.orientation !== orientation) this.preserveFocus(() => { grid.orientation = orientation; });
	}

	layout(width: number, height: number): void {
		if (this.dimension?.width === width && this.dimension.height === height) return;
		this.dimension = { width, height };
		this.changing = true;
		try {
			if (!this.persistLayout) this.fitChatPanes(this.items);
			this.grid.value!.layout(width, height);
		}
		finally { this.changing = false; }
		this.scheduleRestore();
		// Resizing the host doesn't change the user's split. Only seed a new layout here.
		if (!this.savedLayout) this.captureLayout();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) this.restoreFrame.clear();
		else this.scheduleRestore();
	}

	private replaceGrid(descriptor: ISerializedGrid): void {
		this.gridListener.clear();
		this.grid.clear();
		// Keep the live panes and their proportions through constrained resizes.
		const grid = this.grid.value = SerializableGrid.deserialize(descriptor, { fromJSON: data => data as SessionGridItem }, { preserveSplitWeights: true, coalescePointerMoves: true });
		this.element.append(grid.element);
		// SplitView updates its persistent weights on release, after the last drag preview.
		this.gridListener.value = Event.any(grid.onDidSashChange, grid.onDidSashReset)(() => this.captureLayout());
		if (this.dimension) grid.layout(this.dimension.width, this.dimension.height);
	}

	private preserveFocus(update: () => void): void {
		const focused = this.element.ownerDocument.activeElement;
		const restore = isHTMLElement(focused) && this.element.contains(focused);
		update();
		if (restore && focused.isConnected && focused.ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
	}

	private captureLayout(): void {
		if (!this.persistLayout || this.changing || this.restorePending || this.restoring || this.grid.value?.hasMaximizedView() || !this.dimension?.width || !this.dimension.height || this.items.some(item => item.entry.id === 'empty')) return;
		this.savedLayout = this.grid.value!.serialize() as SessionGridSnapshot;
		this._onDidChangeLayout.fire(this.savedLayout);
	}

	private scheduleRestore(): void {
		if (!this.persistLayout || !this.visible || this.grid.value?.hasMaximizedView() || !this.restorePending || !this.dimension?.width || !this.dimension.height || this.restoreFrame.value) return;
		this.restoreFrame.value = scheduleAtNextAnimationFrame(this.element.ownerDocument.defaultView!, () => {
			this.restoreFrame.clear();
			if (this.items.some(item => item.entry.id === 'empty')) return;
			this.changing = true;
			try {
				if (this.legacyWidths) {
					const widths = this.items.map(item => this.legacyWidths!.get(item.entry.id) ?? this.grid.value!.getViewSize(item).width);
					const total = widths.reduce((sum, width) => sum + width, 0);
					this.savedLayout = {
						...this.dimension!, orientation: Orientation.HORIZONTAL,
						root: {
							type: 'branch', size: this.dimension!.height, data: this.items.map((item, index) => ({
								type: 'leaf', data: { id: item.entry.id }, size: widths[index]! / total * this.dimension!.width,
							}))
						},
					};
					this.legacyWidths = undefined;
				}
				if (this.savedLayout) {
					const bindings = new Map(this.items.map(item => [item.entry.id, item]));
					const descriptor = bindLayout(this.savedLayout, bindings);
					if (descriptor) {
						this.preserveFocus(() => this.replaceGrid(descriptor));
						if ([...layoutIds(this.savedLayout)].every(id => bindings.has(id))) this.restoring = false;
					} else {
						this.savedLayout = undefined;
						this.restoring = false;
					}
				}
			} finally {
				this.changing = false;
				this.restorePending = false;
			}
			if (this.savedLayout) {
				const state = this.serialize();
				if (state) this._onDidChangeLayout.fire(state);
			} else {
				this.captureLayout();
			}
		});
	}
}

/** Borrows a live view; only its identity and geometry enter persisted grid state. */
class SessionGridItem implements ISerializableView {
	constructor(public entry: ISessionGridEntry) { }
	get element() { return this.entry.view.element; }
	get minimumWidth() { return this.entry.view.minimumWidth; }
	get maximumWidth() { return this.entry.view.maximumWidth; }
	get minimumHeight() { return this.entry.view.minimumHeight; }
	get maximumHeight() { return this.entry.view.maximumHeight; }
	get onDidChange() { return this.entry.view.onDidChange; }
	layout(...bounds: Parameters<IView['layout']>): void {
		this.entry.view.layout(...bounds);
	}
	toJSON(): { readonly id: string; } { return { id: this.entry.id }; }
}

function horizontalLayout(items: readonly SessionGridItem[], width: number): ISerializedGrid {
	return {
		orientation: Orientation.HORIZONTAL, width, height: 1,
		root: { type: 'branch', size: 1, data: items.map(data => ({ type: 'leaf', data, size: width / items.length })) }
	};
}

function bindLayout(layout: SessionGridSnapshot, bindings: ReadonlyMap<string, SessionGridItem>): ISerializedGrid | undefined {
	const bind = (node: SessionGridNode): ISerializedNode[] => {
		if (node.type === 'leaf') {
			const view = bindings.get(node.data.id);
			return view ? [{ type: 'leaf', data: view, size: node.size }] : [];
		}
		const data = node.data.flatMap(bind);
		return data.length ? [{ ...node, data }] : [];
	};
	const [root] = bind(layout.root);
	if (!root) return undefined;
	return { ...layout, root };
}

function layoutIds(layout: SessionGridSnapshot): Set<string> {
	const ids = (node: SessionGridNode): string[] => node.type === 'leaf' ? [node.data.id] : node.data.flatMap(ids);
	return new Set(ids(layout.root));
}

function renameLayout(layout: SessionGridSnapshot, renames: ReadonlyMap<string, string>): SessionGridSnapshot {
	const rename = (node: SessionGridNode): SessionGridNode => node.type === 'leaf'
		? { ...node, data: { id: renames.get(node.data.id) ?? node.data.id } }
		: { ...node, data: node.data.map(rename) };
	return { ...layout, root: { ...layout.root, data: layout.root.data.map(rename) } };
}

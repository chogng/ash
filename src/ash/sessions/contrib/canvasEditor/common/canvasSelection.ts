import { canvasRuntime } from '../../canvas/common/engine/canvasRuntime.js';
import type { CanvasFrame, CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { equalSets } from '../../../../base/common/collections.js';
import type { CanvasModel, SelectionCapabilities } from '../../canvas/common/model/canvasModel.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { ShapeEntry } from '../../canvas/common/model/canvasShapes.js';

const anchors = new WeakCachedFunction((nodes: readonly CanvasPoint[]) => {
	const rows = new Float64Array(nodes.length * 2);
	for (let i = 0; i < nodes.length; i++) {
		rows[i * 2] = nodes[i].x;
		rows[i * 2 + 1] = nodes[i].y;
	}
	return rows;
});

/** Selection and the active path node belong to a view, never to the saved document. */
export class CanvasSelection {
	constructor(private readonly model: CanvasModel) { }

	private readonly state = new (canvasRuntime().CanvasSelection)();
	private selected?: { ids?: ReadonlySet<string>; version: string; plan?: SelectionCapabilities; shapes?: readonly CanvasShape[]; single?: ShapeEntry; };
	private nodes?: ReadonlySet<number>;
	private widths?: ReadonlySet<string>;
	public dispose(): void { this.state.free(); }
	public [Symbol.dispose](): void { this.dispose(); }

	public get contourIndex(): number { return this.state.contour; }
	public set contourIndex(index: number) { this.state.contour = index; }
	public editingVector = false;
	public paintingVector = false;
	public editingWidth = false;
	public paintId: string | undefined;
	public gradientStopId: string | undefined;
	public editingGradient = false;
	public effectId: string | undefined;
	public editingBlur = false;
	public blurHandle: 'start' | 'end' = 'end';
	public get widthPointIds(): ReadonlySet<string> { return this.widths ??= new Set(this.state.widths()); }
	public clearWidths(): void { this.state.clearWidths(); this.widths = undefined; }
	public selectWidth(id: string, additive = false): void {
		this.state.selectWidth(id, additive);
		this.widths = undefined;
		this.editingVector = this.editingWidth = true;
	}
	public get nodeIndices(): ReadonlySet<number> { return this.nodes ??= new Set(this.state.nodes()); }
	public get nodeIndex(): number { return this.state.node; }
	public set nodeIndex(index: number) { this.state.selectNode(this.contourIndex, index, false); this.nodes = undefined; }
	public selectNode(contour: number, index: number, additive = false): void {
		this.state.selectNode(contour, index, additive);
		this.nodes = undefined;
		this.editingVector = true;
	}
	public selectAllNodes(count: number): void {
		this.state.selectAllNodes(count);
		this.nodes = undefined;
	}
	public marquee(frame: CanvasFrame, nodes: readonly CanvasPoint[], bounds: Omit<CanvasFrame, 'rotation'>): void {
		this.state.marquee(new Float64Array([frame.x, frame.y, frame.width, frame.height, frame.rotation]), anchors.get(nodes),
			new Float64Array([bounds.x, bounds.y, bounds.width, bounds.height]));
		this.nodes = undefined;
	}

	public get editingHandles(): boolean {
		return this.editingVector || this.editingWidth || this.editingGradient || this.editingBlur;
	}

	// A pane replaces its ID snapshot on every selection change. A new document
	// version invalidates the derived controls even if all IDs survived.
	private get current() {
		const version = this.model.version;
		if (this.selected?.version !== version) this.selected = { version, ids: this.selected?.ids };
		return this.selected;
	}

	public get ids(): ReadonlySet<string> { return this.current.ids ??= new Set(this.state.ids()); }
	public get plan(): SelectionCapabilities {
		const current = this.current;
		return current.plan ??= this.model.selectionCapabilities(this.state);
	}

	/** A path can keep its object ID while a menu or asynchronous edit targets different nodes. */
	public capture(): () => boolean {
		const ids = this.ids;
		const { editingVector, contourIndex, nodeIndex, editingWidth, paintingVector } = this;
		const nodes = editingVector && this.nodeIndices;
		const widths = editingWidth && this.widthPointIds;
		return () => equalSets(ids, this.ids) && editingVector === this.editingVector &&
			editingWidth === this.editingWidth && paintingVector === this.paintingVector &&
			(!nodes || contourIndex === this.contourIndex && nodeIndex === this.nodeIndex && equalSets(nodes, this.nodeIndices)) &&
			(!widths || equalSets(widths, this.widthPointIds));
	}

	public matches(shapes: readonly CanvasShape[]): boolean {
		const ids = this.ids;
		return ids.size === shapes.length && (shapes === this.current.shapes || shapes.every(shape => ids.has(shape.id)));
	}

	public get singleEntry(): ShapeEntry | undefined {
		const current = this.current;
		const ids = this.ids;
		if (ids.size !== 1) return;
		if (!current.single) {
			const [id] = ids;
			current.single = this.model.getShapeEntry(id);
		}
		return current.single;
	}

	public get singleShape(): CanvasShape | undefined { return this.singleEntry?.shape; }

	/** Keep document order and exclude children already covered by a selected parent. */
	public get shapes(): readonly CanvasShape[] {
		const current = this.current;
		if (!current.shapes && this.ids.size === 1) {
			const shape = this.singleShape;
			return current.shapes = shape ? [shape] : [];
		}
		return current.shapes ??= this.model.getShapeEntries(this.ids, { rootsOnly: true }).map(entry => entry.shape);
	}

	public set(ids: readonly string[]): void {
		this.effectId = undefined;
		this.editingBlur = false;
		this.blurHandle = 'end';
		this.state.set([...ids]);
		this.selected = this.nodes = this.widths = undefined;
		this.editingVector = this.paintingVector = this.editingWidth = this.editingGradient = false;
		this.paintId = this.gradientStopId = undefined;
	}

	public add(id: string): void { this.state.add(id); this.selected = undefined; }
	public toggle(id: string): void { this.state.toggle(id); this.selected = undefined; }

	public retain(): boolean {
		if (!this.model.retainSelection(this.state)) return false;
		this.selected = undefined;
		return true;
	}
}

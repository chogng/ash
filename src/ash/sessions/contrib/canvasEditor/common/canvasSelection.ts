import { canvasRuntime } from './engine/canvasRuntime.js';
import type { CanvasFrame, CanvasPoint } from './canvasGeometry.js';
import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { equalSets } from '../../../../base/common/collections.js';
import type { CanvasModel } from './model/canvasModel.js';
import type { CanvasShape } from './model/canvasDocument.js';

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
	private selected?: ReadonlySet<string>;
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

	public get ids(): ReadonlySet<string> { return this.selected ??= new Set(this.state.ids()); }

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
		return this.ids.size === shapes.length && shapes.every(shape => this.ids.has(shape.id));
	}

	public get singleShape(): CanvasShape | undefined {
		if (this.ids.size !== 1) return undefined;
		const [id] = this.ids;
		return this.model.getShapeEntry(id)?.shape;
	}

	/** Keep document order and exclude children already covered by a selected parent. */
	public get shapes(): readonly CanvasShape[] {
		return this.model.getShapeEntries(this.ids, { rootsOnly: true }).map(entry => entry.shape);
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

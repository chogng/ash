import { equalSets } from '../../../../base/common/collections.js';
import type { CanvasModel } from './model/canvasModel.js';
import type { CanvasShape } from './model/canvasDocument.js';

/** Selection and the active path node belong to a view, never to the saved document. */
export class CanvasSelection {
	constructor(private readonly model: CanvasModel) { }

	private readonly selectedIds = new Set<string>();
	public contourIndex = 0;
	public editingVector = false;
	public paintingVector = false;
	public editingWidth = false;
	public paintId: string | undefined;
	public gradientStopId: string | undefined;
	public editingGradient = false;
	public effectId: string | undefined;
	public editingBlur = false;
	public blurHandle: 'start' | 'end' = 'end';
	public readonly widthPointIds = new Set<string>();
	public selectWidth(id: string, additive = false): void {
		if (!additive) { this.widthPointIds.clear(); }
		if (additive && this.widthPointIds.has(id)) { this.widthPointIds.delete(id); } else { this.widthPointIds.add(id); }
		this.editingVector = true; this.editingWidth = true;
	}
	private activeNode = 0;
	public readonly nodeIndices = new Set<number>([0]);
	public get nodeIndex(): number { return this.activeNode; }
	public set nodeIndex(index: number) { this.activeNode = index; this.nodeIndices.clear(); this.nodeIndices.add(index); }
	public selectNode(contour: number, index: number, additive = false): void {
		if (contour !== this.contourIndex || !additive) { this.nodeIndices.clear(); }
		this.contourIndex = contour; this.activeNode = index; this.editingVector = true;
		if (additive && this.nodeIndices.has(index)) { this.nodeIndices.delete(index); } else { this.nodeIndices.add(index); }
	}

	public get editingHandles(): boolean {
		return this.editingVector || this.editingWidth || this.editingGradient || this.editingBlur;
	}

	public get ids(): ReadonlySet<string> { return this.selectedIds; }

	/** A path can keep its object ID while a menu or asynchronous edit targets different nodes. */
	public capture(): () => boolean {
		const ids = new Set(this.ids);
		const { editingVector, contourIndex, nodeIndex, editingWidth, paintingVector } = this;
		const nodes = editingVector && new Set(this.nodeIndices);
		const widths = editingWidth && new Set(this.widthPointIds);
		return () => equalSets(ids, this.ids) && editingVector === this.editingVector &&
			editingWidth === this.editingWidth && paintingVector === this.paintingVector &&
			(!nodes || contourIndex === this.contourIndex && nodeIndex === this.nodeIndex && equalSets(nodes, this.nodeIndices)) &&
			(!widths || equalSets(widths, this.widthPointIds));
	}

	public matches(shapes: readonly CanvasShape[]): boolean {
		return this.selectedIds.size === shapes.length && shapes.every(shape => this.selectedIds.has(shape.id));
	}

	public get singleShape(): CanvasShape | undefined {
		if (this.selectedIds.size !== 1) return undefined;
		const [id] = this.selectedIds;
		return this.model.getShapeEntry(id)?.shape;
	}

	/** Keep document order and exclude children already covered by a selected parent. */
	public get shapes(): readonly CanvasShape[] {
		return this.model.getShapeEntries(this.selectedIds, { rootsOnly: true }).map(entry => entry.shape);
	}

	public set(ids: readonly string[]): void {
		this.effectId = undefined;
		this.editingBlur = false;
		this.blurHandle = 'end';
		this.selectedIds.clear();
		for (const id of ids) { this.selectedIds.add(id); }
		this.nodeIndex = 0; this.contourIndex = 0; this.editingVector = false; this.paintingVector = false; this.editingWidth = false; this.widthPointIds.clear(); this.paintId = undefined; this.gradientStopId = undefined; this.editingGradient = false;
	}

	public add(id: string): void { this.selectedIds.add(id); }

	public toggle(id: string): void {
		if (this.selectedIds.has(id)) { this.selectedIds.delete(id); }
		else { this.selectedIds.add(id); }
	}

	public retain(): boolean {
		const count = this.selectedIds.size;
		for (const id of this.selectedIds) { if (!this.model.getShapeEntry(id)) { this.selectedIds.delete(id); } }
		return this.selectedIds.size !== count;
	}
}

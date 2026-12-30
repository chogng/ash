import type { CanvasScene } from '../../../../../../../.build/canvas/web/ash_canvas.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { CanvasPoint } from '../../common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { placeCanvasShape, type ShapeEntry } from '../../common/model/canvasShapes.js';
import { canvasPathFillContours, type CanvasPathContour } from '../../common/model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours, sampleCanvasContour } from '../../common/model/canvasVectorStroke.js';
import { getCanvasVectorContours, isCanvasVectorGeometryReady } from '../rendering/canvasVectorGeometry.js';

type Path = Extract<CanvasShape, { kind: 'path'; }>;
type Container = Extract<CanvasShape, { kind: 'frame' | 'group'; }>;

function region(path: Path) {
	const points = (contour: CanvasPathContour) => sampleCanvasContour(path, contour).map(({ x, y }) => [x, y]);
	return {
		evenOdd: path.fillRule === 'evenodd',
		fill: canvasPathFillContours(path).map(points),
		strokes: canvasStrokeLayers(path).map(layer => ({
			alignment: layer.alignment, tolerance: (path.widthPoints?.length ? 0 : layer.width / 2) + 3,
			contours: layer.contours.map(contour => ({ closed: contour.closed, points: points(contour) })),
		})),
	};
}

function regions(shape: CanvasShape) {
	if (shape.kind === 'path') {
		const result = [region(shape)];
		for (const contours of [canvasVariableStrokeContours(shape), canvasEndpointContours(shape)]) {
			if (contours.length) result.push(region({
				...shape, network: undefined, nodes: contours[0].nodes, closed: true, subpaths: contours.slice(1),
				strokeWidth: 0, widthPoints: undefined, strokeAlignment: 'center', fillRule: 'nonzero',
			}));
		}
		return result;
	}
	if (shape.kind === 'group' && shape.booleanOperation && isCanvasVectorGeometryReady()) {
		const contours = getCanvasVectorContours(shape);
		return contours.length ? [region({ ...shape, kind: 'path', nodes: contours[0].nodes, closed: contours[0].closed, subpaths: contours.slice(1), strokeWidth: 0 })] : [];
	}
	return undefined;
}

function project(shape: CanvasShape, parent: number | undefined) {
	const { kind, x, y, width, height, rotation, locked } = shape;
	return {
		kind, parent, x, y, width, height, rotation, locked, hidden: shape.visible === false,
		contentWidth: shape.kind === 'group' ? shape.contentWidth : undefined,
		clip: shape.kind === 'frame' && shape.clip,
		atomic: shape.kind === 'frame' && (!!shape.instance || shape.component?.kind === 'main'),
		regions: regions(shape),
	};
}

/** A view owns its scoped Rust index and drag. The working copy retains the rich Ash objects. */
export class WasmCanvasScene extends Disposable {
	private scene: CanvasScene | undefined;
	private roots: readonly CanvasShape[] | undefined;
	private entries: ShapeEntry[] = [];
	private readonly slots = new Map<string, number>();
	private parents: (number | undefined)[] = [];
	private version?: string;
	private vectorReady = false;
	private dragging = false;

	constructor(private readonly Scene: typeof CanvasScene) { super(); }

	override dispose(): void {
		this.reset();
		super.dispose();
	}

	private reset(): void {
		this.dragging = false;
		this.scene?.free();
		this.scene = undefined;
		this.entries = [];
		this.roots = undefined;
		this.slots.clear();
	}

	/** A new topology gets a fresh index. Same-order edits transfer only the modified nodes. */
	update(shapes: readonly CanvasShape[], version: string): readonly ShapeEntry[] {
		const ready = isCanvasVectorGeometryReady();
		if (this.roots === shapes && this.version === version && this.vectorReady === ready) return this.entries;
		const flat: CanvasShape[] = [], parents: (number | undefined)[] = [];
		const visit = (siblings: readonly CanvasShape[], parent?: number) => {
			for (const shape of siblings) {
				const slot = flat.push(shape) - 1;
				parents.push(parent);
				if (shape.kind === 'frame' || shape.kind === 'group') visit(shape.children, slot);
			}
		};
		visit(shapes);
		let geometry: Float64Array;
		if (!this.scene || ready !== this.vectorReady || flat.length !== this.entries.length || flat.some((shape, i) =>
			this.slots.get(shape.id) !== i || this.parents[i] !== parents[i] || this.entries[i].shape.kind !== shape.kind)) {
			this.reset();
			this.scene = new this.Scene(JSON.stringify(flat.map((shape, i) => project(shape, parents[i]))));
			geometry = this.scene.geometry();
			flat.forEach((shape, i) => this.slots.set(shape.id, i));
		} else {
			if (version !== this.version) this.cancelDrag();
			const patches = [];
			for (const [i, shape] of flat.entries()) {
				if (shape !== this.entries[i].shape) patches.push([i, project(shape, parents[i])]);
			}
			geometry = patches.length ? this.scene.patch(JSON.stringify(patches)) : new Float64Array();
		}
		this.roots = shapes;
		this.version = version;
		this.vectorReady = ready;
		this.parents = parents;
		const next = this.entries.slice();
		// Rust returns sparse world frames in parent-before-child order.
		for (let offset = 0; offset < geometry.length; offset += 7) {
			const i = geometry[offset], shape = flat[i], parentIndex = parents[i];
			const parent = parentIndex === undefined ? undefined : next[parentIndex];
			const parentScale = geometry[offset + 6];
			const world = !parent ? shape : shape.motion
				? placeCanvasShape(parent.world, shape, parentScale)
				: { ...shape, x: geometry[offset + 1], y: geometry[offset + 2], width: geometry[offset + 3], height: geometry[offset + 4], rotation: geometry[offset + 5] };
			next[i] = { shape, world, parentScale, parent: parent?.shape as Container | undefined, ancestors: parent ? [...parent.ancestors, parent.shape.id] : [] };
		}
		for (const [i, parent] of parents.entries()) {
			if (parent !== undefined && next[i].parent !== flat[parent]) next[i] = { ...next[i], parent: flat[parent] as Container };
		}
		this.entries = next;
		return next;
	}

	hit(point: CanvasPoint, deep: boolean, contours: boolean): CanvasShape | undefined {
		const slot = this.scene?.hit(point.x, point.y, deep, contours);
		return slot === undefined ? undefined : this.entries[slot].shape;
	}

	beginDrag(version: string, shapes: readonly CanvasShape[]): boolean {
		if (!this.scene || this.version !== version || !shapes.length || shapes.some(shape => shape.locked || shape.visible === false || !this.slots.has(shape.id))) return false;
		this.scene.beginDrag(version, Uint32Array.from(shapes, shape => this.slots.get(shape.id)!));
		this.dragging = true;
		return true;
	}

	preview(version: string, shapes: readonly CanvasShape[], delta: CanvasPoint): CanvasShape[] | undefined {
		if (!this.dragging || !this.scene || this.version !== version) return undefined;
		const positions = this.scene.preview(version, delta.x, delta.y);
		return shapes.map((shape, i) => ({ ...shape, x: positions[i * 2], y: positions[i * 2 + 1] }));
	}

	resize(version: string, delta: CanvasPoint, corner: CanvasPoint, proportional: boolean) {
		if (!this.dragging || !this.scene || this.version !== version) return undefined;
		const [x, y, width, height] = this.scene.resize(version, delta.x, delta.y, corner.x, corner.y, proportional);
		return { x, y, width, height };
	}

	endDrag(version: string): boolean {
		this.dragging = false;
		return this.scene?.endDrag(version) ?? false;
	}

	cancelDrag(): void {
		this.dragging = false;
		this.scene?.cancelDrag();
	}
}

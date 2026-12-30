import { canvasRuntime, type CanvasScene } from './canvasRuntime.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { CanvasPoint } from '../canvasGeometry.js';
import { snapshotShapeEntries, type CanvasShape } from '../model/canvasDocument.js';
import { canvasShapeEntries, canvasSlots, type ShapeEntry } from '../model/canvasShapes.js';
import { canvasPathFillContours, type CanvasPathContour } from '../model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours, sampleCanvasContour } from '../model/canvasVectorStroke.js';


type Path = Extract<CanvasShape, { kind: 'path'; }>;
type Contours = (shape: CanvasShape) => readonly CanvasPathContour[] | undefined;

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

function regions(shape: CanvasShape, resolve?: Contours) {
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
	if (shape.kind === 'group' && shape.booleanOperation && resolve) {
		const contours = resolve(shape);
		if (!contours) return undefined;
		return contours.length ? [region({ ...shape, kind: 'path', nodes: contours[0].nodes, closed: contours[0].closed, subpaths: contours.slice(1), strokeWidth: 0 })] : [];
	}
	return undefined;
}

function project(shape: CanvasShape, parent: number | undefined, resolve?: Contours) {
	const { kind, x, y, width, height, rotation, locked } = shape;
	return {
		kind, parent, frame: [x, y, width, height, rotation], locked, hidden: shape.visible === false,
		contentWidth: shape.kind === 'group' ? shape.contentWidth : undefined,
		clip: shape.kind === 'frame' && shape.clip,
		atomic: shape.kind === 'frame' && (!!shape.instance || shape.component?.kind === 'main'),
		regions: regions(shape, resolve),
	};
}

/** A view owns its scoped Rust index and drag. The working copy retains the rich Ash objects. */
export class WasmCanvasScene extends Disposable {
	private scene: CanvasScene | undefined;
	private roots: readonly CanvasShape[] | undefined;
	private entries: readonly ShapeEntry[] = [];
	private readonly slots = new Map<string, number>();
	private parents: (number | undefined)[] = [];
	private version?: string;
	private contours?: Contours;
	private dragging = false;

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
	update(shapes: readonly CanvasShape[], version: string, resolve?: Contours): readonly ShapeEntry[] {
		if (this.roots === shapes && this.version === version && this.contours === resolve) return this.entries;
		const slots = canvasSlots(shapes);
		const { flat, parents } = slots;
		let geometry: Float64Array | undefined;
		if (!this.scene || resolve !== this.contours || flat.length !== this.entries.length || flat.some((shape, i) =>
			this.slots.get(shape.id) !== i || this.parents[i] !== parents[i] || this.entries[i].shape.kind !== shape.kind)) {
			this.reset();
			this.scene = new (canvasRuntime().CanvasScene)(JSON.stringify(flat.map((shape, i) => project(shape, parents[i], resolve))));
			flat.forEach((shape, i) => this.slots.set(shape.id, i));
		} else {
			if (version !== this.version) this.cancelDrag();
			const patches = [];
			for (const [i, shape] of flat.entries()) {
				if (shape !== this.entries[i].shape) patches.push([i, project(shape, parents[i], resolve)]);
			}
			geometry = patches.length ? this.scene.patch(JSON.stringify(patches)) : new Float64Array();
		}
		this.roots = shapes;
		this.version = version;
		this.contours = resolve;
		this.parents = parents;
		this.entries = snapshotShapeEntries(shapes, () => canvasShapeEntries(slots, geometry ?? this.scene!.geometry(), this.entries));
		return this.entries;
	}

	hit(point: CanvasPoint, deep: boolean, contours: boolean): CanvasShape | undefined {
		const slot = this.scene?.hit(point.x, point.y, deep, contours);
		return slot === undefined ? undefined : this.entries[slot].shape;
	}

	beginDrag(version: string, shapes: readonly CanvasShape[]): boolean {
		this.cancelDrag();
		if (!this.scene || this.version !== version || shapes.some(shape => !this.slots.has(shape.id))) return false;
		this.dragging = this.scene.beginDrag(version, Uint32Array.from(shapes, shape => this.slots.get(shape.id)!));
		return this.dragging;
	}

	preview(version: string, shapes: readonly CanvasShape[], delta: CanvasPoint): CanvasShape[] | undefined {
		if (!this.dragging || !this.scene || this.version !== version) return undefined;
		const positions = this.scene.preview(version, delta.x, delta.y);
		return shapes.map((shape, i) => ({ ...shape, x: positions[i * 2], y: positions[i * 2 + 1] }));
	}

	resize(version: string, delta: CanvasPoint, corner: CanvasPoint, proportional: boolean) {
		if (!this.dragging || !this.scene || this.version !== version) return undefined;
		const values = this.scene.resize(version, delta.x, delta.y, corner.x, corner.y, proportional);
		if (!values.length) return undefined;
		const [x, y, width, height, scale, pivotX, pivotY] = values;
		return { bounds: { x, y, width, height }, siblings: values.length === 7 ? { scale, pivot: { x: pivotX, y: pivotY } } : undefined };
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

/** Pick within a detached scope, such as the original clipped page for asset insertion. */
export function hitTestCanvasShapes(shapes: readonly CanvasShape[], point: CanvasPoint, deep = false): CanvasShape | undefined {
	using scene = new WasmCanvasScene();
	scene.update(shapes, '');
	return scene.hit(point, deep, false);
}

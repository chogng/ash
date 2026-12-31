import { NativeBoard } from '../../common/model/canvasNativeBoard.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../../common/model/canvasVectorStroke.js';
import { intersectCanvasNetwork, paintCanvasNetworkFromPath, toCanvasVectorNetwork, canvasNetworkContours, canvasNetworkRegions, networkRows, type CanvasVectorNetwork, type CanvasVectorIntersection } from '../../common/model/canvasVectorNetwork.js';
import { localize } from '../../../../../nls.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasPathFillContours, canvasPathStrokeContours, canvasShapeContours, type CanvasPath, type CanvasPathContour } from '../../common/model/canvasVector.js';

let engine: typeof import('../../../../../../../.build/canvas-geometry/web/ash_canvas_geometry_runtime.js') | undefined;
let loading: Promise<void> | undefined;
const cache = new WeakMap<CanvasShape, readonly CanvasPathContour[]>();

/** Keep the cubic sweep and offset engine out of the initial editor load. */
export function loadCanvasVectorGeometry(): Promise<void> {
	return loading ??= import('../../../../../../../.build/canvas-geometry/web/ash_canvas_geometry_runtime.js').then(async module => {
		await module.default();
		engine = module;
	}).catch(error => { loading = undefined; throw error; });
}
export function isCanvasVectorGeometryReady(): boolean { return !!engine; }

function needsGeometry(shape: CanvasShape): boolean {
	return shape.kind === 'group' && !!shape.booleanOperation
		|| (shape.kind === 'frame' || shape.kind === 'group') && shape.children.some(needsGeometry);
}

export function ensureCanvasVectorGeometry(shapes: readonly CanvasShape[]): Promise<void> | undefined {
	if (!engine && !NativeBoard.get(shapes) && shapes.some(needsGeometry)) return loadCanvasVectorGeometry();
	return undefined;
}

function writePath(rows: number[], contours: readonly CanvasPathContour[]) {
	rows.push(contours.length);
	for (const { closed, nodes } of contours) {
		rows.push(+closed, nodes.length);
		for (const { x, y, incoming, outgoing } of nodes) rows.push(x, y, incoming.x, incoming.y, outgoing.x, outgoing.y);
	}
}

function readPath(rows: Float64Array, fill?: string): CanvasPathContour[] {
	const contours: CanvasPathContour[] = [];
	for (let i = 0; i < rows.length;) {
		const count = rows[i++], nodes = [];
		for (let j = 0; j < Math.abs(count); j++, i += 6) {
			nodes.push({ x: rows[i], y: rows[i + 1], incoming: { x: rows[i + 2], y: rows[i + 3] }, outgoing: { x: rows[i + 4], y: rows[i + 5] } });
		}
		contours.push({ closed: count > 0, nodes, ...(fill ? { fill } : {}) });
	}
	return contours;
}

/** Offset is baked only when the user confirms; callers can reuse these contours for a history-free preview. */
export function offsetCanvasVector(shape: CanvasShape, amount: number, join: 'miter' | 'round'): readonly CanvasPathContour[] {
	if (!engine) { return []; }
	let closed = shape.kind === 'path' ? canvasPathFillContours(shape) : shape.kind === 'group' ? getCanvasVectorContours(shape) : canvasShapeContours(shape);
	let open: readonly CanvasPathContour[] = shape.kind === 'path' ? canvasPathStrokeContours(shape).filter(contour => !contour.closed) : [];
	if (shape.kind === 'path' && shape.network) {
		const regions = canvasNetworkRegions(shape.network), boundaries = new Set(regions.flatMap(region => region.key.split(',')));
		// Region boundaries are offset with their fill; only loose branches need a separate open offset.
		open = canvasNetworkContours({ ...shape.network, edges: shape.network.edges.filter(edge => !boundaries.has(edge.id)) });
		if (!closed.length) { closed = canvasPathStrokeContours(shape).filter(contour => contour.closed).map(contour => ({ ...contour, fill: '#00000000' })); }
	}
	const colors = [...new Set(closed.map(contour => contour.fill ?? shape.fill))];
	const results: CanvasPathContour[] = [];
	const append = (contours: readonly CanvasPathContour[], color?: string) => {
		const rows: number[] = [];
		writePath(rows, contours);
		const offset = engine!.offset(Float64Array.from(rows), shape.width, shape.height, amount, join === 'round', shape.kind === 'path' && shape.fillRule === 'evenodd');
		results.push(...readPath(offset, color !== shape.fill ? color : undefined));
	};
	for (const color of colors) append(closed.filter(contour => (contour.fill ?? shape.fill) === color), color);
	if (open.length) append(open);
	return results;
}

export function getCanvasNetworkIntersections(network: CanvasVectorNetwork, width: number, height: number): readonly CanvasVectorIntersection[] {
	if (!engine) return [];
	const rows = engine.intersections(networkRows.get(network), width, height);
	const hits: CanvasVectorIntersection[] = [];
	for (let i = 0; i < rows.length; i += 4) {
		hits.push({ first: { edge: rows[i], time: rows[i + 1] }, second: { edge: rows[i + 2], time: rows[i + 3] } });
	}
	return hits;
}

export function intersectCanvasPath(path: CanvasPath, network = toCanvasVectorNetwork(path), hits = getCanvasNetworkIntersections(network, path.width, path.height)) {
	const edit = intersectCanvasNetwork(network, hits, path.network);
	// A compound path can contain holes whose winding becomes visible only after subdivision.
	const result = hits.length && !path.network ? paintCanvasNetworkFromPath(path, edit.network) : edit.network;
	return { network: result, vertices: edit.vertices, changed: hits.length > 0 };
}

function writeOperand(rows: number[], shape: CanvasShape) {
	rows.push(shape.x, shape.y, shape.width, shape.height, shape.rotation);
	if (shape.visible === false) { rows.push(-1); return; }
	if (shape.kind === 'group') {
		rows.push(({ union: 1, subtract: 2, intersect: 3, exclude: 4 })[shape.booleanOperation ?? 'union'], shape.contentWidth, shape.contentHeight, shape.children.length);
		for (const child of shape.children) writeOperand(rows, child);
		return;
	}
	const path = shape.kind === 'path' ? shape : undefined;
	const dash = path?.dashArray ?? [];
	rows.push(0, +(path?.fillRule === 'evenodd'), ({ miter: 0, round: 1, bevel: 2 })[path?.strokeJoin ?? 'miter'],
		({ butt: 0, round: 1, square: 2 })[path?.strokeCap ?? 'butt'], dash.length, ...dash);
	writePath(rows, path ? canvasPathFillContours(path) : canvasShapeContours(shape).filter(contour => contour.closed));
	if (!path?.strokeWidth) { rows.push(0, 0); return; }
	const variable = canvasVariableStrokeContours(path);
	const strokes = variable.length ? [] : canvasStrokeLayers(path);
	rows.push(strokes.length);
	for (const stroke of strokes) {
		rows.push(stroke.width, ({ center: 0, inside: 1, outside: -1 })[stroke.alignment]);
		writePath(rows, stroke.contours);
	}
	const extras = [variable, canvasEndpointContours(path)].filter(contours => contours.length);
	rows.push(extras.length);
	for (const contours of extras) writePath(rows, contours);
}

/** Rendering, flattening and export share contours in the root's local box. */
export function getCanvasVectorContours(shape: CanvasShape, strokeOnly = false, clip?: { x: number; y: number; width: number; height: number; }): readonly CanvasPathContour[] {
	if (!engine) return [];
	const cached = !strokeOnly && !clip && cache.get(shape);
	if (cached) return cached;
	const rows: number[] = [];
	writeOperand(rows, shape);
	const bounds = clip ? Float64Array.of(clip.x, clip.y, clip.width, clip.height) : new Float64Array();
	try {
		const contours = readPath(engine.contours(Float64Array.from(rows), strokeOnly, bounds));
		if (!strokeOnly && !clip) cache.set(shape, contours);
		return contours;
	} catch (error) {
		if (error instanceof Error && error.message === 'vectorComplexDash') throw new Error(localize('sessions.design.vectorComplexDash', 'Increase the dash lengths before outlining this path.'));
		throw error;
	}
}

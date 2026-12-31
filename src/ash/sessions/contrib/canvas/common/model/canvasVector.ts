import { canvasRuntime } from '../engine/canvasRuntime.js';
import { canvasSegments } from './canvasShapes.js';
import { samePathContours } from './canvasPathBuffer.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { splitCubicBezier, type CanvasPoint } from '../canvasGeometry.js';
import { canvasNetworkContours, canvasNetworkNodes, canvasNetworkFillContours, canvasNetworkStrokeContours } from './canvasVectorNetwork.js';
import type { CanvasPathNode, CanvasShape } from './canvasDocument.js';

export type CanvasBooleanOperation = 'union' | 'subtract' | 'intersect' | 'exclude';
export interface CanvasPathContour {
	readonly nodes: readonly CanvasPathNode[];
	readonly closed: boolean;
	readonly fill?: string;
}
export type CanvasPath = Extract<CanvasShape, { kind: 'path'; }>;

/** Local cubic controls depend on the design size, but not the layer pose or paint. */
export function sameCanvasPathGeometry(a: CanvasPath, b: CanvasPath): boolean {
	return samePathContours(a, b) && a.network === b.network
		&& a.closed === b.closed && a.cornerSmoothing === b.cornerSmoothing && a.width === b.width && a.height === b.height;
}

export function needsCanvasPathGroup(shape: CanvasPath): boolean {
	return !!(shape.network || shape.strokeAlignment && shape.strokeAlignment !== 'center' || shape.nodes.some(node => node.endpoint)
		|| shape.widthPoints?.length || shape.subpaths?.some(contour => contour.closed !== shape.closed || contour.fill || contour.nodes.some(node => node.endpoint)));
}

/** The first contour retains the original file contract; subpaths contain only additional contours. */
export function canvasPathContours(path: CanvasPath): readonly CanvasPathContour[] {
	return path.network ? canvasNetworkContours(path.network) : [{ nodes: path.nodes, closed: path.closed }, ...(path.subpaths ?? [])];
}
export function canvasNodeOffset(path: CanvasPath, contour: number): number {
	if (path.network || !contour) return 0;
	return canvasPathContours(path).slice(0, contour).reduce((sum, item) => sum + item.nodes.length, 0);
}

const editingContours = new WeakCachedFunction((path: CanvasPath) =>
	path.network ? [{ nodes: canvasNetworkNodes(path.network), closed: false }] : canvasPathContours(path));
export function canvasPathEditingContours(path: CanvasPath): readonly CanvasPathContour[] {
	return editingContours.get(path);
}
export function canvasPathFillContours(path: CanvasPath): readonly CanvasPathContour[] {
	return path.network
		? roundCanvasVectorCorners(canvasNetworkFillContours(path.network), path.width, path.height, path.cornerSmoothing)
		: canvasPathStrokeContours(path).filter(contour => contour.closed);
}
const strokeContours = new WeakCachedFunction((path: CanvasPath) => roundCanvasVectorCorners(
	path.network ? canvasNetworkStrokeContours(path.network) : canvasPathContours(path), path.width, path.height, path.cornerSmoothing));
export function canvasPathStrokeContours(path: CanvasPath): readonly CanvasPathContour[] {
	return strokeContours.get(path);
}
export function withCanvasPathContours(path: CanvasPath, contours: readonly CanvasPathContour[]): CanvasPath {
	const { network: _network, ...rest } = path;
	const fill = contours[0]?.fill ?? path.fill;
	return { ...rest, fill, nodes: contours[0]?.nodes ?? [], closed: contours[0]?.closed ?? false, subpaths: contours.slice(1).map(contour => fill !== path.fill && !contour.fill ? { ...contour, fill: path.fill } : contour) };
}

export function canvasControlPoints(nodes: readonly (CanvasPoint | CanvasPathNode)[]): CanvasPoint[] {
	const points: CanvasPoint[] = [];
	for (const node of nodes) {
		points.push(node);
		if ('incoming' in node) points.push(node.incoming, node.outgoing);
	}
	return points;
}

/** Normalize pen handles, freehand samples and connector routes into a local path frame. */
export function canvasPathGeometry(points: readonly (CanvasPoint | CanvasPathNode)[], start?: CanvasPathNode['endpoint'], end?: CanvasPathNode['endpoint']) {
	const controls = canvasControlPoints(points);
	const rows = new Float64Array(controls.length * 2);
	for (let i = 0; i < controls.length; i++) {
		rows[2 * i] = controls[i].x;
		rows[2 * i + 1] = controls[i].y;
	}
	const [x, y, width, height] = canvasRuntime().normalizeContour(rows);
	let offset = 0;
	const read = () => ({ x: rows[offset++], y: rows[offset++] });
	const nodes = points.map((point, index): CanvasPathNode => {
		const anchor = read();
		if ('incoming' in point) return { ...point, ...anchor, incoming: read(), outgoing: read() };
		const endpoint = index === 0 ? start : index === points.length - 1 ? end : undefined;
		return { ...anchor, incoming: anchor, outgoing: anchor, ...(endpoint ? { endpoint } : {}) };
	});
	return { x, y, width, height, rotation: 0, nodes };
}

export function fitCanvasPathBounds(path: CanvasPath): CanvasPath {
	const contours = canvasPathContours(path);
	const rows = contours.map(contour => {
		if (contour.nodes.length !== 1) return canvasSegments(contour);
		const [{ x, y }] = contour.nodes;
		return Float64Array.of(x, y, x, y, x, y, x, y);
	});
	const segments = rows.length === 1 ? rows[0] : new Float64Array(rows.reduce((n, value) => n + value.length, 0));
	if (!segments.length) return path;
	if (rows.length > 1) {
		let offset = 0;
		for (const value of rows) { segments.set(value, offset); offset += value.length; }
	}
	const [x, y, width, height, left, top] = canvasRuntime().fitPath(Float64Array.of(path.x, path.y, path.width, path.height, path.rotation), segments);
	const point = (p: CanvasPoint) => ({ x: (p.x * path.width - left) / width, y: (p.y * path.height - top) / height });
	return withCanvasPathContours({ ...path, ...(path.widthPoints ? { widthPoints: path.widthPoints.map(point => ({ ...point })) } : {}), x, y, width, height }, contours.map(contour => ({ ...contour, nodes: contour.nodes.map(node => ({ ...node, ...point(node), incoming: point(node.incoming), outgoing: point(node.outgoing) })) })));
}
export function canvasPathData(contours: readonly CanvasPathContour[], frame: { x: number; y: number; width: number; height: number; }): string {
	const point = (p: CanvasPoint): string => `${frame.x + p.x * frame.width} ${frame.y + p.y * frame.height}`;
	return contours.filter(contour => contour.nodes.length).map(({ nodes, closed }) => {
		let data = `M ${point(nodes[0])}`;
		for (let index = 0; index < nodes.length - (closed ? 0 : 1); index++) {
			const start = nodes[index], end = nodes[(index + 1) % nodes.length];
			data += ` C ${point(start.outgoing)} ${point(end.incoming)} ${point(end)}`;
		}
		return data + (closed ? ' Z' : '');
	}).join(' ');
}
export function isCanvasVector(shape: CanvasShape): boolean {
	return shape.kind === 'rectangle' || shape.kind === 'ellipse' || shape.kind === 'path' || (shape.kind === 'group' && shape.children.every(isCanvasVector));
}
/** Basic shapes become cubic contours without sampling their curves. */
export function canvasShapeContours(shape: CanvasShape): readonly CanvasPathContour[] {
	if (shape.kind === 'path') { return canvasPathContours(shape); }
	if (shape.kind !== 'rectangle' && shape.kind !== 'ellipse') return [];
	const rows = canvasRuntime().primitiveContour(shape.kind === 'ellipse');
	return [{ closed: true, nodes: Array.from({ length: rows.length / 6 }, (_, i) => readNode(rows, i * 6)) }];
}

function readNode(rows: Float64Array, i: number): CanvasPathNode {
	return { x: rows[i], y: rows[i + 1], incoming: { x: rows[i + 2], y: rows[i + 3] }, outgoing: { x: rows[i + 4], y: rows[i + 5] } };
}

export function moveCanvasPathNode(node: CanvasPathNode, point: 'anchor' | 'incoming' | 'outgoing', target: CanvasPoint, width: number, height: number, independent = false): CanvasPathNode {
	const input = Float64Array.of(node.x, node.y, node.incoming.x, node.incoming.y, node.outgoing.x, node.outgoing.y, target.x, target.y, width, height);
	const rows = canvasRuntime().movePathNode(input, point === 'anchor' ? 0 : point === 'incoming' ? 1 : 2, independent ? 'none' : node.mirroring ?? 'none');
	return { ...node, ...readNode(rows, 0), ...(independent && point !== 'anchor' && { mirroring: 'none' as const }) };
}

/** de Casteljau splitting preserves the original cubic exactly, including both neighbouring handles. */
export function splitCanvasPathSegment(contour: CanvasPathContour, index: number, t = .5): CanvasPathContour {
	const nodes = contour.nodes.slice(), next = (index + 1) % nodes.length;
	if (!nodes.length || (!contour.closed && next === 0)) { return contour; }
	const a = nodes[index], b = nodes[next];
	const [left, right] = splitCubicBezier(a, a.outgoing, b.incoming, b, t);
	nodes[index] = { ...a, outgoing: left[1] };
	nodes[next] = { ...b, incoming: right[2] };
	nodes.splice(index + 1, 0, { ...left[3], incoming: left[2], outgoing: right[1], mirroring: 'angle' });
	return { ...contour, nodes };
}

/** Locate a cubic for point insertion; splitting still uses the exact curve, never the hit-test samples. */
export function nearestCanvasPathSegment(path: CanvasPath, point: CanvasPoint, tolerance: number): { contour: number; segment: number; t: number; } | undefined {
	let best: { contour: number; segment: number; t: number; } | undefined;
	for (const [contour, value] of canvasPathContours(path).entries()) {
		const controls = canvasSegments(value);
		const hit = canvasRuntime().nearestSegment(controls, path.width, path.height, point.x, point.y, tolerance);
		if (hit) {
			best = { contour, segment: hit[0], t: hit[1] };
			tolerance = hit[2];
		}
	}
	return best;
}

function contourRows(contour: CanvasPathContour): Float64Array {
	const input = new Float64Array(contour.nodes.length * 7);
	for (const [i, node] of contour.nodes.entries()) {
		input.set([node.x, node.y, node.incoming.x, node.incoming.y, node.outgoing.x, node.outgoing.y, node.cornerRadius ?? 0], i * 7);
	}
	return input;
}

export function setContourHandles(contour: CanvasPathContour, selected: ReadonlySet<number>, width: number, height: number, mode: NonNullable<CanvasPathNode['mirroring']> | 'corner'): CanvasPathContour {
	const edits = canvasRuntime().pathHandles(contourRows(contour), Uint32Array.from(selected), contour.closed, width, height, mode);
	const mirroring = mode === 'corner' ? 'none' : mode;
	const nodes = contour.nodes.slice();
	for (let i = 0; i < edits.length; i += 5) {
		const index = edits[i];
		nodes[index] = { ...nodes[index], mirroring, incoming: { x: edits[i + 1], y: edits[i + 2] }, outgoing: { x: edits[i + 3], y: edits[i + 4] } };
	}
	return { ...contour, nodes };
}

/** Radius stays on the editable anchor in pixels; the two tangent points exist only in rendered geometry. */
function roundCanvasVectorCorners(contours: readonly CanvasPathContour[], width: number, height: number, smoothing = 0): readonly CanvasPathContour[] {
	return contours.map(contour => {
		if (!contour.nodes.some(node => node.cornerRadius)) return contour;
		const rows = canvasRuntime().roundCorners(contourRows(contour), contour.closed, width, height, smoothing);
		const nodes: CanvasPathNode[] = [];
		for (let i = 0; i < rows.length; i += 7) {
			const source = rows[i + 6];
			nodes.push({
				...(source < 0 ? undefined : contour.nodes[source]),
				x: rows[i], y: rows[i + 1], incoming: { x: rows[i + 2], y: rows[i + 3] }, outgoing: { x: rows[i + 4], y: rows[i + 5] },
			});
		}
		return { ...contour, nodes };
	});
}

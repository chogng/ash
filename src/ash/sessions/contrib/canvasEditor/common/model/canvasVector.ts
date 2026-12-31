import { samePathContours } from './canvasPathBuffer.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { cubicBezierPoint } from '../canvasBezier.js';
import { canvasPointBounds, canvasPointFromCenter, splitCubicBezier, type CanvasPoint } from '../canvasGeometry.js';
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
	const { x, y, width, height } = canvasPointBounds(canvasControlPoints(points), 1);
	const normalize = (point: CanvasPoint) => ({ x: (point.x - x) / width, y: (point.y - y) / height });
	const nodes = points.map((point, index): CanvasPathNode => {
		const anchor = normalize(point);
		if ('incoming' in point) return { ...point, ...anchor, incoming: normalize(point.incoming), outgoing: normalize(point.outgoing) };
		const endpoint = index === 0 ? start : index === points.length - 1 ? end : undefined;
		return { ...anchor, incoming: anchor, outgoing: anchor, ...(endpoint ? { endpoint } : {}) };
	});
	return { x, y, width, height, rotation: 0, nodes };
}

/** Reframe baked geometry without moving it on the canvas, including rotated layers and Bézier extrema. */
export function fitCanvasPathBounds(path: CanvasPath): CanvasPath {
	const contours = canvasPathContours(path), points: CanvasPoint[] = [];
	for (const contour of contours) {
		for (const node of contour.nodes) points.push(node);
		for (let i = 0; i < contour.nodes.length - (contour.closed ? 0 : 1); i++) {
			const a = contour.nodes[i], b = contour.nodes[(i + 1) % contour.nodes.length];
			for (const key of ['x', 'y'] as const) {
				const p = a[key], q = a.outgoing[key], r = b.incoming[key], s = b[key];
				const A = -p + 3 * q - 3 * r + s, B = 2 * (p - 2 * q + r), C = q - p, discriminant = B * B - 4 * A * C;
				const roots = Math.abs(A) < 1e-12 ? Math.abs(B) < 1e-12 ? [] : [-C / B] : discriminant < 0 ? [] : [(-B + Math.sqrt(discriminant)) / (2 * A), (-B - Math.sqrt(discriminant)) / (2 * A)];
				for (const t of roots) { if (t > 0 && t < 1) { points.push(cubicBezierPoint(a, a.outgoing, b.incoming, b, t)); } }
			}
		}
	}
	if (!points.length) { return path; }
	const bounds = canvasPointBounds(points);
	const left = bounds.x * path.width, top = bounds.y * path.height;
	const width = Math.max(1e-6, bounds.width * path.width), height = Math.max(1e-6, bounds.height * path.height);
	const center = canvasPointFromCenter(path, left + width / 2 - path.width / 2, top + height / 2 - path.height / 2);
	const point = (p: CanvasPoint) => ({ x: (p.x * path.width - left) / width, y: (p.y * path.height - top) / height });
	return withCanvasPathContours({ ...path, ...(path.widthPoints ? { widthPoints: path.widthPoints.map(point => ({ ...point })) } : {}), x: center.x - width / 2, y: center.y - height / 2, width, height }, contours.map(contour => ({ ...contour, nodes: contour.nodes.map(node => ({ ...node, ...point(node), incoming: point(node.incoming), outgoing: point(node.outgoing) })) })));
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
	const node = (x: number, y: number): CanvasPathNode => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	if (shape.kind === 'rectangle') { return [{ closed: true, nodes: [node(0, 0), node(1, 0), node(1, 1), node(0, 1)] }]; }
	if (shape.kind === 'ellipse') {
		const k = 0.5522847498307936 / 2;
		return [{
			closed: true, nodes: [
				{ x: .5, y: 0, incoming: { x: .5 - k, y: 0 }, outgoing: { x: .5 + k, y: 0 } },
				{ x: 1, y: .5, incoming: { x: 1, y: .5 - k }, outgoing: { x: 1, y: .5 + k } },
				{ x: .5, y: 1, incoming: { x: .5 + k, y: 1 }, outgoing: { x: .5 - k, y: 1 } },
				{ x: 0, y: .5, incoming: { x: 0, y: .5 + k }, outgoing: { x: 0, y: .5 - k } },
			]
		}];
	}
	return [];
}

/** Handles follow a moved anchor. Mirroring is evaluated in design pixels, not normalized fractions. */
export function moveCanvasPathNode(node: CanvasPathNode, point: 'anchor' | 'incoming' | 'outgoing', target: CanvasPoint, width: number, height: number, independent = false): CanvasPathNode {
	if (point === 'anchor') {
		const dx = target.x - node.x, dy = target.y - node.y;
		return { ...node, ...target, incoming: { x: node.incoming.x + dx, y: node.incoming.y + dy }, outgoing: { x: node.outgoing.x + dx, y: node.outgoing.y + dy } };
	}
	const opposite = point === 'incoming' ? 'outgoing' : 'incoming';
	const mode = independent ? 'none' : node.mirroring ?? 'none';
	if (mode === 'none') { return { ...node, [point]: target, ...(independent ? { mirroring: 'none' as const } : {}) }; }
	const dx = (target.x - node.x) * width, dy = (target.y - node.y) * height;
	const length = Math.hypot(dx, dy);
	const ratio = mode === 'angle-length' ? 1 : length ? Math.hypot((node[opposite].x - node.x) * width, (node[opposite].y - node.y) * height) / length : 0;
	return { ...node, [point]: target, [opposite]: { x: node.x - dx * ratio / width, y: node.y - dy * ratio / height } };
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
	let best: { contour: number; segment: number; t: number; } | undefined, distance = tolerance;
	for (const [contour, value] of canvasPathContours(path).entries()) {
		for (let segment = 0; segment < value.nodes.length - (value.closed ? 0 : 1); segment++) {
			const a = value.nodes[segment], b = value.nodes[(segment + 1) % value.nodes.length];
			const at = (t: number) => {
				const u = 1 - t;
				return { x: (u ** 3 * a.x + 3 * u * u * t * a.outgoing.x + 3 * u * t * t * b.incoming.x + t ** 3 * b.x) * path.width, y: (u ** 3 * a.y + 3 * u * u * t * a.outgoing.y + 3 * u * t * t * b.incoming.y + t ** 3 * b.y) * path.height };
			};
			const gap = (t: number) => { const value = at(t); return Math.hypot(value.x - point.x, value.y - point.y); };
			for (let step = 0; step < 32; step++) {
				let low = step / 32, high = (step + 1) / 32;
				for (let iteration = 0; iteration < 12; iteration++) { const a = low + (high - low) / 3, b = high - (high - low) / 3; if (gap(a) < gap(b)) { high = b; } else { low = a; } }
				const t = (low + high) / 2, current = gap(t);
				if (current < distance) { distance = current; best = { contour, segment, t }; }
			}
		}
	}
	return best;
}

/** Radius stays on the editable anchor in pixels; the two tangent points exist only in rendered geometry. */
function roundCanvasVectorCorners(contours: readonly CanvasPathContour[], width: number, height: number, smoothing = 0): readonly CanvasPathContour[] {
	const pixel = (p: CanvasPoint): CanvasPoint => ({ x: p.x * width, y: p.y * height });
	const normalized = (p: CanvasPoint): CanvasPoint => ({ x: p.x / width, y: p.y / height });
	const distance = (a: CanvasPoint, b: CanvasPoint) => Math.hypot(a.x - b.x, a.y - b.y);
	const straight = (a: CanvasPathNode, b: CanvasPathNode) => {
		const p = pixel(a), q = pixel(b), length = distance(p, q);
		return [a.outgoing, b.incoming].every(handle => { const h = pixel(handle); return Math.abs((h.x - p.x) * (q.y - p.y) - (h.y - p.y) * (q.x - p.x)) < 1e-7 * Math.max(1, length) && distance(p, h) + distance(h, q) < length + 1e-7; });
	};
	return contours.map(contour => {
		const { nodes, closed } = contour;
		const corners = nodes.map((node, i) => {
			if (!node.cornerRadius || (!closed && (i === 0 || i === nodes.length - 1))) { return undefined; }
			const before = nodes[(i + nodes.length - 1) % nodes.length], after = nodes[(i + 1) % nodes.length];
			if (!straight(before, node) || !straight(node, after)) { return undefined; }
			const a = pixel(before), p = pixel(node), b = pixel(after), left = distance(a, p), right = distance(b, p);
			if (Math.min(left, right) < 1e-8) { return undefined; }
			const u = { x: (a.x - p.x) / left, y: (a.y - p.y) / left }, v = { x: (b.x - p.x) / right, y: (b.y - p.y) / right };
			const angle = Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y)));
			if (angle < 1e-5 || Math.PI - angle < 1e-5) { return undefined; }
			return { p, u, v, angle, trim: Math.min(node.cornerRadius / Math.tan(angle / 2), left, right) };
		});
		// Adjacent radii share the available edge instead of overlapping or changing the stored values.
		const factors = nodes.map(() => 1);
		for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
			const j = (i + 1) % nodes.length, sum = (corners[i]?.trim ?? 0) + (corners[j]?.trim ?? 0), length = distance(pixel(nodes[i]), pixel(nodes[j]));
			if (sum > length) { factors[i] = Math.min(factors[i], length / sum); factors[j] = Math.min(factors[j], length / sum); }
		}
		const smooth = nodes.map(() => smoothing);
		for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
			const j = (i + 1) % nodes.length, base = (corners[i]?.trim ?? 0) * factors[i] + (corners[j]?.trim ?? 0) * factors[j];
			const available = base > 0 ? Math.max(0, distance(pixel(nodes[i]), pixel(nodes[j])) / base - 1) : smoothing;
			smooth[i] = Math.min(smooth[i], available); smooth[j] = Math.min(smooth[j], available);
		}
		return {
			...contour, nodes: nodes.flatMap((node, i): CanvasPathNode[] => {
				const corner = corners[i];
				if (!corner) { return [{ ...node, ...(corners[(i + nodes.length - 1) % nodes.length] ? { incoming: { x: node.x, y: node.y } } : {}), ...(corners[(i + 1) % nodes.length] ? { outgoing: { x: node.x, y: node.y } } : {}) }]; }
				const { p, u, v, angle } = corner, trim = corner.trim * factors[i];
				const radius = trim * Math.tan(angle / 2), handle = 4 / 3 * Math.tan((Math.PI - angle) / 4) * radius;
				const a = { x: p.x + u.x * trim, y: p.y + u.y * trim }, b = { x: p.x + v.x * trim, y: p.y + v.y * trim };
				if (smooth[i] > 1e-6) {
					// https://www.figma.com/blog/desperately-seeking-squircles/
					// Figma's construction replaces each end of the circular arc with a cubic.
					// Its first three controls are collinear (zero initial curvature); a = 2b
					// gives the visible smoothing range. Short edges consume smoothing before radius.
					const turn = Math.PI - angle, alpha = smooth[i] * turn / 2, extent = trim * (1 + smooth[i]);
					const sign = Math.sign(-u.x * v.y + u.y * v.x), normal = { x: sign * u.y, y: -sign * u.x };
					const center = { x: a.x + normal.x * radius, y: a.y + normal.y * radius };
					const rotate = (point: CanvasPoint, angle: number): CanvasPoint => ({ x: center.x + (point.x - center.x) * Math.cos(angle) - (point.y - center.y) * Math.sin(angle), y: center.y + (point.x - center.x) * Math.sin(angle) + (point.y - center.y) * Math.cos(angle) });
					const start = { x: p.x + u.x * extent, y: p.y + u.y * extent }, end = { x: p.x + v.x * extent, y: p.y + v.y * extent };
					const left = rotate(a, sign * alpha), right = rotate(b, -sign * alpha);
					const tangent = (point: CanvasPoint) => ({ x: -sign * (point.y - center.y) / radius, y: sign * (point.x - center.x) / radius });
					const t1 = tangent(left), t2 = tangent(right), transition = radius * Math.tan(alpha / 2), arc = 4 / 3 * Math.tan((turn - 2 * alpha) / 4) * radius;
					const c1 = { x: left.x - t1.x * transition, y: left.y - t1.y * transition }, c2 = { x: right.x + t2.x * transition, y: right.y + t2.y * transition };
					return [
						{ ...normalized(start), incoming: normalized(start), outgoing: normalized({ x: start.x + (c1.x - start.x) * 2 / 3, y: start.y + (c1.y - start.y) * 2 / 3 }) },
						{ ...normalized(left), incoming: normalized(c1), outgoing: normalized({ x: left.x + t1.x * arc, y: left.y + t1.y * arc }) },
						{ ...normalized(right), incoming: normalized({ x: right.x - t2.x * arc, y: right.y - t2.y * arc }), outgoing: normalized(c2) },
						{ ...normalized(end), incoming: normalized({ x: end.x + (c2.x - end.x) * 2 / 3, y: end.y + (c2.y - end.y) * 2 / 3 }), outgoing: normalized(end) },
					];
				}
				return [{ ...normalized(a), incoming: normalized(a), outgoing: normalized({ x: a.x - u.x * handle, y: a.y - u.y * handle }) }, { ...normalized(b), incoming: normalized({ x: b.x - v.x * handle, y: b.y - v.y * handle }), outgoing: normalized(b) }];
			})
		};
	});
}

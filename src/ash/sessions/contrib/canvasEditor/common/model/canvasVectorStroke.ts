import { findFirstIdxMonotonousOrArrLen } from '../../../../../base/common/arraysFind.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { cubicBezierPoint } from '../canvasBezier.js';
import { flattenCubicBezier, projectToSegment, type CanvasPoint } from '../canvasGeometry.js';
import { canvasPathStrokeContours, type CanvasPath, type CanvasPathContour, canvasPathContours, splitCanvasPathSegment } from './canvasVector.js';
import { canvasNetworkAdjacency } from './canvasVectorNetwork.js';
import { reverseCanvasNodes, type CanvasEndpoint } from './canvasShapes.js';

/** Endpoint identity follows its anchor through reversal and network conversion, not the traversal order. */
export function canvasPathEndpoints(path: CanvasPath): readonly { contour: number; index: number; style: CanvasEndpoint; explicit: boolean; point: CanvasPoint; direction: CanvasPoint; }[] {
	const endpoint = (contour: number, index: number, points: readonly CanvasPoint[], style?: CanvasEndpoint) => {
		const point = points[0], next = points.slice(1).find(p => Math.hypot((p.x - point.x) * path.width, (p.y - point.y) * path.height) > 1e-8);
		const dx = next ? (point.x - next.x) * path.width : 1, dy = next ? (point.y - next.y) * path.height : 0, length = Math.hypot(dx, dy);
		return { contour, index, point, explicit: style !== undefined, style: style ?? path.strokeCap ?? 'butt', direction: { x: dx / length, y: dy / length } };
	};
	if (path.network) {
		const { vertices, edges } = path.network;
		const incident = canvasNetworkAdjacency(path.network);
		return vertices.flatMap((point, index) => {
			if (incident[index].length !== 1) { return []; }
			const edge = edges[incident[index][0]], start = edge.start === index;
			return [endpoint(0, index, [point, start ? edge.outgoing : edge.incoming, start ? edge.incoming : edge.outgoing, vertices[start ? edge.end : edge.start]], point.endpoint)];
		});
	}
	return canvasPathContours(path).flatMap((contour, ci) => contour.closed || contour.nodes.length < 2 ? [] : [0, contour.nodes.length - 1].map(index => {
		const start = index === 0, node = contour.nodes[index], neighbor = contour.nodes[start ? 1 : index - 1];
		return endpoint(ci, index, [node, start ? node.outgoing : node.incoming, start ? neighbor.incoming : neighbor.outgoing, neighbor], node.endpoint);
	}));
}

/** Open subpaths remain centered; a closed contour's fill rule determines its interior, including holes. */
export function canvasStrokeLayers(path: CanvasPath): readonly { contours: readonly CanvasPathContour[]; width: number; alignment: 'center' | 'inside' | 'outside'; }[] {
	const contours = canvasPathStrokeContours(path).flatMap(contour => { const trimmed = path.widthPoints?.length ? contour : trimArrowStroke(contour, path.width, path.height, path.strokeWidth); return trimmed ? [trimmed] : []; }), alignment = path.widthPoints?.length ? 'center' : path.strokeAlignment ?? 'center';
	if (alignment === 'center') { return [{ contours, width: path.strokeWidth, alignment }]; }
	return [
		{ contours: contours.filter(contour => contour.closed), width: path.strokeWidth * 2, alignment },
		{ contours: contours.filter(contour => !contour.closed), width: path.strokeWidth, alignment: 'center' as const },
	].filter(layer => layer.contours.length);
}

/** Filled endpoint outlines are shared by SVG, hit testing, booleans and Outline stroke. */
export function canvasEndpointContours(path: CanvasPath): readonly CanvasPathContour[] {
	if (!path.strokeWidth || path.widthPoints?.length) { return []; }
	return canvasPathEndpoints(path).flatMap(endpoint => {
		if (path.dashArray?.length && !endpoint.explicit) { return []; }
		const { point, direction: u, style } = endpoint, width = path.strokeWidth, half = width / 2, length = width * 3;
		const at = (x: number, y: number): CanvasPoint => ({ x: point.x + (u.x * x - u.y * y) / path.width, y: point.y + (u.y * x + u.x * y) / path.height });
		const polygon = (points: readonly (readonly [number, number])[]): CanvasPathContour => ({ closed: true, nodes: points.map(([x, y]) => { const p = at(x, y); return { ...p, incoming: p, outgoing: p }; }) });
		if (style === 'butt') { return []; }
		if (style === 'square') { return [polygon([[0, -half], [half, -half], [half, half], [0, half]])]; }
		if (style === 'round' || style === 'circle-arrow') {
			const radius = style === 'round' ? half : width * 1.5, cx = style === 'round' ? 0 : -radius, k = radius * .5522847498307936;
			return [{
				closed: true, nodes: [
					{ ...at(cx + radius, 0), incoming: at(cx + radius, -k), outgoing: at(cx + radius, k) },
					{ ...at(cx, radius), incoming: at(cx + k, radius), outgoing: at(cx - k, radius) },
					{ ...at(cx - radius, 0), incoming: at(cx - radius, k), outgoing: at(cx - radius, -k) },
					{ ...at(cx, -radius), incoming: at(cx - k, -radius), outgoing: at(cx + k, -radius) },
				]
			}];
		}
		if (style === 'triangle-arrow') { return [polygon([[0, 0], [-length, length / Math.sqrt(3)], [-length, -length / Math.sqrt(3)]])]; }
		if (style === 'reverse-triangle') { return [polygon([[-length, 0], [0, -length / Math.sqrt(3)], [0, length / Math.sqrt(3)]])]; }
		if (style === 'diamond-arrow') { return [polygon([[0, 0], [-length / 2, length / 2], [-length, 0], [-length / 2, -length / 2]])]; }
		const d = half / Math.sqrt(2);
		return [polygon([[-length - d, -length + d], [-length + d, -length - d], [Math.SQRT2 * half, 0], [-length + d, length + d], [-length - d, length - d], [-Math.SQRT2 * half, 0]])];
	});
}


/** The line stops inside a solid tip, so a thick butt end cannot protrude from its point.
 * Only a split parameter is sampled; the remaining body keeps the exact original cubic. */
function trimArrowStroke(contour: CanvasPathContour, width: number, height: number, weight: number): CanvasPathContour | undefined {
	if (contour.closed) { return contour; }
	const inset = (style: CanvasEndpoint | undefined) => style === 'triangle-arrow' || style === 'diamond-arrow' ? weight : style === 'circle-arrow' ? weight / 2 : 0;
	const start = inset(contour.nodes[0]?.endpoint), end = inset(contour.nodes.at(-1)?.endpoint);
	if (!start && !end) { return contour; }
	const distance = (a: CanvasPoint, b: CanvasPoint) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
	const trim = (contour: CanvasPathContour, remaining: number): CanvasPathContour | undefined => {
		if (!remaining) { return contour; }
		for (let i = 0; i < contour.nodes.length - 1; i++) {
			const a = contour.nodes[i], b = contour.nodes[i + 1], at = (t: number) => cubicBezierPoint(a, a.outgoing, b.incoming, b, t);
			let previous: CanvasPoint = a;
			for (let step = 1; step <= 64; step++) {
				const current = at(step / 64), length = distance(previous, current);
				if (length > remaining) {
					let low = (step - 1) / 64, high = step / 64;
					for (let iteration = 0; iteration < 24; iteration++) { const middle = (low + high) / 2; if (distance(previous, at(middle)) < remaining) { low = middle; } else { high = middle; } }
					return { ...contour, nodes: splitCanvasPathSegment(contour, i, (low + high) / 2).nodes.slice(i + 1) };
				}
				remaining -= length; previous = current;
			}
		}
		return undefined;
	};
	const reverse = (contour: CanvasPathContour): CanvasPathContour => ({ ...contour, nodes: reverseCanvasNodes(contour.nodes) });
	const first = trim(contour, start); if (!first) { return undefined; }
	if (!end) { return first; }
	const last = trim(reverse(first), end); return last ? reverse(last) : undefined;
}

export function supportsCanvasVariableWidth(path: CanvasPath): boolean {
	if (path.dashArray?.length) { return false; }
	return !path.network || canvasNetworkAdjacency(path.network).every(edges => edges.length <= 2);
}

interface Sample extends CanvasPoint { readonly distance: number; }
/** Picking and width editing use the same arc length, including non-square layer bounds. */
const contourSamples = new WeakCachedFunction((path: CanvasPath) => new WeakCachedFunction((contour: CanvasPathContour): readonly Sample[] => {
	const samples: Sample[] = [];
	const pixel = (p: CanvasPoint) => ({ x: p.x * path.width, y: p.y * path.height });
	for (let i = 0; i < contour.nodes.length - (contour.closed ? 0 : 1); i++) {
		const a = contour.nodes[i], b = contour.nodes[(i + 1) % contour.nodes.length];
		const curve = flattenCubicBezier([pixel(a), pixel(a.outgoing), pixel(b.incoming), pixel(b)], .05);
		if (!samples.length) samples.push({ ...curve[0], distance: 0 });
		for (let j = 1; j < curve.length; j++) {
			const before = samples.at(-1)!, point = curve[j];
			const length = Math.hypot(point.x - before.x, point.y - before.y);
			if (length > 1e-9) samples.push({ ...point, distance: before.distance + length });
		}
	}
	return samples;
}));

export function sampleCanvasContour(path: CanvasPath, contour: CanvasPathContour): readonly Sample[] {
	return contourSamples.get(path).get(contour);
}

/** Used by the canvas handles, the numeric editor, and the stroke outline. */
export function canvasWidthLocation(path: CanvasPath, contour: number, position: number): { point: CanvasPoint; normal: CanvasPoint; length: number; } | undefined {
	const value = canvasPathStrokeContours(path)[contour];
	if (!value) return undefined;
	const points = sampleCanvasContour(path, value);
	if (points.length < 2) return undefined;
	const length = points.at(-1)!.distance, distance = Math.max(0, Math.min(1, position)) * length;
	const low = findFirstIdxMonotonousOrArrLen(points, point => point.distance >= distance, 1, points.length - 1);
	const a = points[low - 1], b = points[low], span = b.distance - a.distance, t = span ? (distance - a.distance) / span : 0;
	return { point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, normal: { x: -(b.y - a.y) / span, y: (b.x - a.x) / span }, length };
}

export function nearestCanvasWidthLocation(path: CanvasPath, point: CanvasPoint, tolerance = Infinity): { contour: number; position: number; } | undefined {
	let best: { contour: number; position: number; } | undefined, distance = tolerance;
	for (const [contour, value] of canvasPathStrokeContours(path).entries()) {
		const points = sampleCanvasContour(path, value);
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1], b = points[i], length = b.distance - a.distance;
			const { t, distance: gap } = projectToSegment(point, a, b);
			if (gap < distance) { distance = gap; best = { contour, position: (a.distance + t * length) / points.at(-1)!.distance }; }
		}
	}
	return best;
}

export function snapCanvasWidthPosition(path: CanvasPath, contour: number, position: number, tolerance: number): number {
	const value = canvasPathStrokeContours(path)[contour], length = value && sampleCanvasContour(path, value).at(-1)?.distance;
	if (!value || !length) { return position; }
	const anchors = value.nodes.map(node => nearestCanvasWidthLocation(path, { x: node.x * path.width, y: node.y * path.height })).filter(point => point?.contour === contour).map(point => point!.position);
	const widths = (path.widthPoints ?? []).filter(point => point.contour === contour).map(point => point.position).sort((a, b) => a - b);
	const stops = [...new Set([0, 1, ...anchors, ...widths])].sort((a, b) => a - b);
	const candidates = [...stops, ...stops.slice(1).map((value, i) => (value + stops[i]) / 2)];
	return candidates.sort((a, b) => Math.abs(a - position) - Math.abs(b - position)).find(value => Math.abs(value - position) * length <= tolerance) ?? position;
}

const widthsCache = new WeakCachedFunction((_path: CanvasPath) => new Map<number, readonly { position: number; width: number; slope?: number; }[]>());
export function canvasWidthAt(path: CanvasPath, contour: number, position: number): number { return canvasWidthPointAt(path, contour, position).width * path.strokeWidth; }
/** Hermite derivatives make insertion a subdivision of the existing width curve, with no visible change. */
export function canvasWidthPointAt(path: CanvasPath, contour: number, position: number): { width: number; slope: number; } {
	const byContour = widthsCache.get(path);
	let stops = byContour.get(contour);
	if (!stops) {
		const closed = canvasPathStrokeContours(path)[contour]?.closed;
		const unique = new Map<number, { width: number; slope?: number; }>();
		for (const point of path.widthPoints ?? []) { if (point.contour === contour) { unique.set(closed && point.position === 1 ? 0 : point.position, point); } }
		const points = [...unique].map(([position, point]) => ({ ...point, position })).sort((a, b) => a.position - b.position);
		if (!points.length) { stops = [{ position: 0, width: 1 }, { position: 1, width: 1 }]; }
		else { stops = closed ? [{ ...points.at(-1)!, position: points.at(-1)!.position - 1 }, ...points, { ...points[0], position: points[0].position + 1 }] : [...(points[0].position ? [{ position: 0, width: 1 }] : []), ...points, ...(points.at(-1)!.position !== 1 ? [{ position: 1, width: 1 }] : [])]; }
		byContour.set(contour, stops);
	}
	const low = findFirstIdxMonotonousOrArrLen(stops, stop => stop.position >= position, 0, stops.length - 1);
	const a = stops[Math.max(0, low - 1)], b = stops[low];
	const t = a.position === b.position ? 0 : Math.max(0, Math.min(1, (position - a.position) / (b.position - a.position)));
	const span = b.position - a.position, left = (a.slope ?? 0) * span, right = (b.slope ?? 0) * span;
	const width = (2 * t ** 3 - 3 * t * t + 1) * a.width + (t ** 3 - 2 * t * t + t) * left + (-2 * t ** 3 + 3 * t * t) * b.width + (t ** 3 - t * t) * right;
	const slope = span ? ((6 * t * t - 6 * t) * a.width + (3 * t * t - 4 * t + 1) * left + (-6 * t * t + 6 * t) * b.width + (3 * t * t - 2 * t) * right) / span : a.slope ?? 0;
	return { width: Math.max(0, width), slope };

}

/** Filled ribbons keep variable width identical in canvas, hit testing, booleans, and SVG export. */
export function canvasVariableStrokeContours(path: CanvasPath): readonly CanvasPathContour[] {
	return outlines.get(path);
}

const outlines = new WeakCachedFunction((path: CanvasPath): readonly CanvasPathContour[] => {
	if (!path.widthPoints?.length || !path.strokeWidth || !supportsCanvasVariableWidth(path)) return [];
	const result: CanvasPathContour[] = [], contours = canvasPathStrokeContours(path);
	const contour = (points: readonly CanvasPoint[]): CanvasPathContour => ({ closed: true, nodes: points.map(point => { const p = { x: point.x / path.width, y: point.y / path.height }; return { ...p, incoming: p, outgoing: p }; }) });
	for (const [index, value] of contours.entries()) {
		const source = sampleCanvasContour(path, value);
		if (source.length < 2) { continue; }
		const length = source.at(-1)!.distance, closed = value.closed;
		const positions = new Set(source.map(point => point.distance / length));
		for (const point of path.widthPoints) { if (point.contour === index) { positions.add(point.position); } }
		// Width interpolation also needs samples on straight lines, where geometric flattening has only endpoints.
		const ordered = [...positions].sort((a, b) => a - b), refined: number[] = [];
		for (let i = 1; i < ordered.length; i++) {
			const count = Math.min(128, Math.max(1, Math.ceil((ordered[i] - ordered[i - 1]) * length / 2)));
			for (let step = 0; step < count; step++) { refined.push(ordered[i - 1] + (ordered[i] - ordered[i - 1]) * step / count); }
		}
		if (!closed) { refined.push(1); }
		const centers = refined.map(position => canvasWidthLocation(path, index, position)!.point);
		const sides: CanvasPoint[][] = [[], []];
		const unit = (a: CanvasPoint, b: CanvasPoint) => { const length = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }; };
		for (let i = 0; i < centers.length; i++) {
			const p = centers[i], first = i === 0, last = i === centers.length - 1, radius = canvasWidthAt(path, index, refined[i]) / 2;
			const before = unit(first ? closed ? centers.at(-1)! : p : centers[i - 1], first && !closed ? centers[1] : p);
			const after = last && !closed ? before : unit(p, centers[(i + 1) % centers.length]);
			for (const [side, sign] of [1, -1].entries()) {
				const n1 = { x: -before.y * sign, y: before.x * sign }, n2 = { x: -after.y * sign, y: after.x * sign };
				const dot = Math.max(-1, Math.min(1, n1.x * n2.x + n1.y * n2.y)), cross = before.x * after.y - before.y * after.x;
				const append = (normal: CanvasPoint) => sides[side].push({ x: p.x + normal.x * radius, y: p.y + normal.y * radius });
				if (path.strokeJoin === 'round' && cross * sign < -1e-6) {
					const start = Math.atan2(n1.y, n1.x), angle = Math.atan2(n1.x * n2.y - n1.y * n2.x, dot), steps = Math.max(1, Math.ceil(Math.abs(angle) / Math.max(.001, Math.min(.15, 2 * Math.acos(Math.max(-1, 1 - .05 / Math.max(.05, radius)))))));
					for (let step = 0; step <= steps; step++) { append({ x: Math.cos(start + angle * step / steps), y: Math.sin(start + angle * step / steps) }); }
				} else if (dot < -.875 || (path.strokeJoin === 'bevel' && cross * sign < -1e-6)) { append(n1); append(n2); }
				else { append({ x: (n1.x + n2.x) / (1 + dot), y: (n1.y + n2.y) / (1 + dot) }); }
			}
		}
		if (closed) { result.push(contour(sides[0]), contour(sides[1].reverse())); continue; }
		const cap = (end: boolean): CanvasPoint[] => {
			const i = end ? centers.length - 1 : 0, p = centers[i], tangent = end ? unit(centers[i - 1], p) : unit(centers[1], p), radius = canvasWidthAt(path, index, end ? 1 : 0) / 2;
			const across = { x: -tangent.y, y: tangent.x };
			if (path.strokeCap === 'round') { const steps = Math.max(20, Math.ceil(Math.PI / Math.max(.001, 2 * Math.acos(Math.max(-1, 1 - .05 / Math.max(.05, radius)))))); return Array.from({ length: steps + 1 }, (_, i) => { const angle = Math.PI * i / steps; return { x: p.x + radius * (across.x * Math.cos(angle) + tangent.x * Math.sin(angle)), y: p.y + radius * (across.y * Math.cos(angle) + tangent.y * Math.sin(angle)) }; }); }
			if (path.strokeCap === 'square') { return [1, -1].map(sign => ({ x: p.x + radius * (tangent.x + across.x * sign), y: p.y + radius * (tangent.y + across.y * sign) })); }
			return [];
		};
		result.push(contour([...sides[0], ...cap(true), ...sides[1].reverse(), ...cap(false)]));
	}
	return result;
});
